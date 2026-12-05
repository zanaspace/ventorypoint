-- ==============================================================================
-- Migration: 20261207120000_sprint08_orders_holds_and_allocation.sql
-- Sprint 8: Orders, Holds & Allocation
-- ==============================================================================
-- Sprints 1-7 got inventory in (SKUs, lots/serials, locations, receiving,
-- putaway) but nothing yet consumes it. This sprint adds orders, holds and an
-- atomic allocation engine that reserves inventory_balances rows against an
-- order using the SKU's configured rotation_rule.
--
--   * orders / order_lines / order_holds / allocations are all RPC-written
--     only (direct INSERT/UPDATE/DELETE revoked from anon/authenticated),
--     same convention as receipts/receipt_lines/putaway_tasks in Sprint 7 —
--     every write here needs validation or atomicity a plain RLS insert can't
--     give (quantity accumulation, hold-state transitions, locked allocation).
--   * event_type_registry already has order.created / order.hold_placed /
--     order.hold_released rows from Sprint 2 (20261009120000_event_store.sql).
--     Their payload_schema is reused as-is: order.created requires
--     "order_number"; order.hold_placed / order.hold_released require
--     "reason_code" (mapped here from hold_type) plus an optional "note".
--     Only order.allocated / order.allocation_released are new event types.
--   * inventory_balances.chk_serial_qty (Sprint 5) only allows a serial row to
--     hold on_hand_qty/allocated_qty in {0,1} with on_hand+allocated <= 1, so
--     allocating a serial must atomically transfer one unit
--     (on_hand_qty -= 1, allocated_qty += 1) in the same guarded UPDATE, never
--     an independent increment; deallocation reverses the same transfer. A
--     non-serial row's available quantity is GREATEST(on_hand_qty -
--     allocated_qty, 0) everywhere in this file.
--   * No existing RPC does concurrent-safe multi-row reservation; allocate_order
--     is the first to use SELECT ... FOR UPDATE over a candidate set of
--     inventory_balances rows, ordered per the SKU's rotation_rule, inside one
--     transaction.
--   * customer_lot rotation reduces to the same ordering as fifo here: every
--     SKU already belongs to exactly one client_account_id in this schema, so
--     "pin to this order's client" is already guaranteed by the sku_id filter
--     itself — there is no multi-client stock pool to disambiguate within one
--     SKU's lots. Documented as a known deviation, not silently assumed.
-- ==============================================================================

-- --------------------------------------------------------------------
-- 0. Register Sprint 8 event types (order.created/hold_placed/hold_released
--    already exist from Sprint 2; only order.allocated/allocation_released
--    are new).
-- --------------------------------------------------------------------
INSERT INTO public.event_type_registry
  (event_type, version, description, entity_type, is_floor_event, consumers, payload_schema)
VALUES
  ('order.allocated', 1, 'An order was allocated (fully or partially) against available inventory.', 'order', false,
    ARRAY['inventory_projection', 'notifications'],
    '{"type":"object","required":["order_id","status"],"properties":{"order_id":{"type":"string"},"status":{"type":"string"},"lines":{"type":"array"}}}'),
  ('order.allocation_released', 1, 'One or more allocations for an order were released back to available stock.', 'order', false,
    ARRAY['inventory_projection'],
    '{"type":"object","required":["order_id"],"properties":{"order_id":{"type":"string"},"order_line_id":{"type":"string"},"released_count":{"type":"number"},"reason":{"type":"string"}}}')
ON CONFLICT (event_type, version) DO UPDATE
  SET description    = EXCLUDED.description,
      entity_type    = EXCLUDED.entity_type,
      is_floor_event = EXCLUDED.is_floor_event,
      consumers      = EXCLUDED.consumers,
      payload_schema = EXCLUDED.payload_schema;

-- --------------------------------------------------------------------
-- 1. Orders / Order Lines (RPC-written only)
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  facility_id uuid NOT NULL REFERENCES public.facilities(id) ON DELETE CASCADE,
  client_account_id uuid NOT NULL REFERENCES public.client_accounts(id) ON DELETE CASCADE,
  order_number text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'validated', 'held', 'allocated', 'partially_allocated', 'cancelled', 'fulfilled')
  ),
  requested_ship_date date,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_order_org_number UNIQUE (organization_id, order_number)
);

CREATE INDEX IF NOT EXISTS idx_orders_facility ON public.orders(facility_id);
CREATE INDEX IF NOT EXISTS idx_orders_client ON public.orders(client_account_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON public.orders(organization_id, status);

COMMENT ON TABLE public.orders IS
  'Client orders. Written only through create_order/validate_order/place_order_hold/release_order_hold/allocate_order/release_allocation — never direct CRUD, since every transition needs validation or locking.';

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members can view orders" ON public.orders;
CREATE POLICY "Members can view orders" ON public.orders
  FOR SELECT TO authenticated
  USING (public.get_user_role(organization_id) IS NOT NULL);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.orders FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  sku_id uuid NOT NULL REFERENCES public.skus(id) ON DELETE CASCADE,
  requested_qty numeric NOT NULL CHECK (requested_qty > 0),
  allocated_qty numeric NOT NULL DEFAULT 0 CHECK (allocated_qty >= 0),
  uom_level text NOT NULL DEFAULT 'each' CHECK (uom_level IN ('each', 'inner', 'case', 'pallet')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'allocated', 'short', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_order_line_sku UNIQUE (order_id, sku_id)
);

COMMENT ON COLUMN public.order_lines.requested_qty IS
  'Always stored in each-equivalent units (converted at add_order_line time via sku_uoms.conversion_factor), so allocate_order can compare directly against inventory_balances.on_hand_qty/allocated_qty, which are also in eaches. uom_level records the unit the line was originally entered in.';

CREATE INDEX IF NOT EXISTS idx_order_lines_order ON public.order_lines(order_id);
CREATE INDEX IF NOT EXISTS idx_order_lines_sku ON public.order_lines(sku_id);
CREATE INDEX IF NOT EXISTS idx_order_lines_status ON public.order_lines(order_id, status);

ALTER TABLE public.order_lines ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members can view order lines" ON public.order_lines;
CREATE POLICY "Members can view order lines" ON public.order_lines
  FOR SELECT TO authenticated
  USING (public.get_user_role((SELECT organization_id FROM public.orders WHERE id = order_id)) IS NOT NULL);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.order_lines FROM anon, authenticated;

-- --------------------------------------------------------------------
-- 2. Order Holds / Allocations (RPC-written only)
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  hold_type text NOT NULL CHECK (hold_type IN ('credit', 'fraud', 'inventory', 'manual', 'compliance')),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released')),
  prior_status text NOT NULL,
  placed_by uuid REFERENCES public.organization_members(id) ON DELETE SET NULL,
  placed_at timestamptz NOT NULL DEFAULT now(),
  released_by uuid REFERENCES public.organization_members(id) ON DELETE SET NULL,
  released_at timestamptz,
  notes text
);

COMMENT ON COLUMN public.order_holds.prior_status IS
  'The order''s status immediately before this hold was placed. release_order_hold restores the earliest non-held prior_status once no hold remains active, so stacked holds unwind back to the order''s real pre-hold state rather than to "held".';

CREATE INDEX IF NOT EXISTS idx_order_holds_order ON public.order_holds(order_id, status);

ALTER TABLE public.order_holds ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members can view order holds" ON public.order_holds;
CREATE POLICY "Members can view order holds" ON public.order_holds
  FOR SELECT TO authenticated
  USING (public.get_user_role((SELECT organization_id FROM public.orders WHERE id = order_id)) IS NOT NULL);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.order_holds FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_line_id uuid NOT NULL REFERENCES public.order_lines(id) ON DELETE CASCADE,
  inventory_balance_id uuid NOT NULL REFERENCES public.inventory_balances(id) ON DELETE RESTRICT,
  lot_id uuid REFERENCES public.lots(id) ON DELETE SET NULL,
  serial_id uuid REFERENCES public.serials(id) ON DELETE SET NULL,
  quantity numeric NOT NULL CHECK (quantity > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released', 'shipped')),
  created_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz
);

COMMENT ON TABLE public.allocations IS
  'One row per inventory_balances draw consumed by an order line. Gives release_allocation and the audit trail an exact link back to what was reserved, instead of a reconstructed guess.';

CREATE INDEX IF NOT EXISTS idx_allocations_order_line ON public.allocations(order_line_id, status);
CREATE INDEX IF NOT EXISTS idx_allocations_balance ON public.allocations(inventory_balance_id);

ALTER TABLE public.allocations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members can view allocations" ON public.allocations;
CREATE POLICY "Members can view allocations" ON public.allocations
  FOR SELECT TO authenticated
  USING (public.get_user_role((
    SELECT o.organization_id FROM public.order_lines ol
    JOIN public.orders o ON o.id = ol.order_id
    WHERE ol.id = order_line_id
  )) IS NOT NULL);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.allocations FROM anon, authenticated;

-- --------------------------------------------------------------------
-- 3. Helpers
-- --------------------------------------------------------------------

-- Any active, non-client member of the organization (create/add/validate).
CREATE OR REPLACE FUNCTION public._require_order_member(p_organization_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL
     OR coalesce(public.get_user_role(p_organization_id)::text, 'client_user') = 'client_user' THEN
    PERFORM public._event_error('scope_denied', 'You cannot manage orders for this organization', '42501');
  END IF;
END;
$$;

-- Supervisor and above only (holds, allocation).
CREATE OR REPLACE FUNCTION public._require_order_manager(p_organization_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL
     OR coalesce(public.get_user_role(p_organization_id)::text, '') NOT IN ('owner', 'admin', 'ops_manager', 'supervisor') THEN
    PERFORM public._event_error('scope_denied', 'Only supervisors and above can perform this action', '42501');
  END IF;
END;
$$;

-- --------------------------------------------------------------------
-- 4. Dashboard RPCs — orders & lines
-- --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_order(
  p_organization_id uuid,
  p_facility_id uuid,
  p_client_account_id uuid,
  p_order_number text,
  p_requested_ship_date date DEFAULT NULL,
  p_notes text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
  v_event_id uuid;
BEGIN
  PERFORM public._require_order_member(p_organization_id);

  IF NOT EXISTS (SELECT 1 FROM public.facilities WHERE id = p_facility_id AND organization_id = p_organization_id) THEN
    PERFORM public._event_error('scope_denied', 'Facility does not belong to this organization', '42501');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.client_accounts WHERE id = p_client_account_id AND organization_id = p_organization_id) THEN
    PERFORM public._event_error('scope_denied', 'Client account does not belong to this organization', '42501');
  END IF;
  IF nullif(trim(p_order_number), '') IS NULL THEN
    RAISE EXCEPTION 'Order number is required.' USING ERRCODE = 'VP080';
  END IF;

  BEGIN
    INSERT INTO public.orders (organization_id, facility_id, client_account_id, order_number, requested_ship_date, notes)
    VALUES (p_organization_id, p_facility_id, p_client_account_id, trim(p_order_number), p_requested_ship_date, p_notes)
    RETURNING * INTO v_order;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'An order with number % already exists.', p_order_number USING ERRCODE = 'VP081';
  END;

  v_event_id := public._record_inventory_event(
    p_organization_id, p_facility_id, p_client_account_id,
    'order.created', 'order', v_order.id,
    jsonb_build_object('order_number', v_order.order_number, 'channel', 'manual'),
    auth.uid()
  );

  RETURN jsonb_build_object('success', true, 'order_id', v_order.id, 'event_id', v_event_id);
END;
$$;

-- Adds (or accumulates onto) a line. Converts to each-equivalent immediately,
-- same conversion pattern as floor_receive_line, so allocate_order never has
-- to re-derive units mid-allocation.
CREATE OR REPLACE FUNCTION public.add_order_line(
  p_order_id uuid,
  p_sku_id uuid,
  p_requested_qty numeric,
  p_uom_level text DEFAULT 'each'
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
  v_sku public.skus;
  v_conversion integer := 1;
  v_each_qty numeric;
  v_line public.order_lines;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found.', p_order_id USING ERRCODE = 'VP082';
  END IF;
  PERFORM public._require_order_member(v_order.organization_id);

  IF v_order.status <> 'draft' THEN
    RAISE EXCEPTION 'Lines can only be added while the order is in draft (current status: %).', v_order.status USING ERRCODE = 'VP083';
  END IF;
  IF p_requested_qty IS NULL OR p_requested_qty <= 0 THEN
    RAISE EXCEPTION 'Quantity must be greater than zero.' USING ERRCODE = 'VP084';
  END IF;
  IF p_uom_level NOT IN ('each', 'inner', 'case', 'pallet') THEN
    RAISE EXCEPTION 'Invalid unit of measure %.', p_uom_level USING ERRCODE = 'VP085';
  END IF;

  SELECT * INTO v_sku FROM public.skus WHERE id = p_sku_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SKU not found.' USING ERRCODE = 'VP086';
  END IF;
  IF v_sku.client_account_id <> v_order.client_account_id THEN
    RAISE EXCEPTION 'SKU % does not belong to this order''s client.', v_sku.code USING ERRCODE = 'VP087';
  END IF;
  -- SKU active/inactive is intentionally not checked here: validate_order
  -- collects that (and every other row problem) into one error list instead
  -- of blocking line-by-line, same per-row-error convention as the Sprint 7
  -- ASN CSV importer.

  IF p_uom_level IS DISTINCT FROM 'each' THEN
    SELECT conversion_factor INTO v_conversion
    FROM public.sku_uoms WHERE sku_id = p_sku_id AND uom_level = p_uom_level;
    IF NOT FOUND THEN
      RAISE EXCEPTION '% has no % packaging tier configured', v_sku.code, p_uom_level USING ERRCODE = 'VP089';
    END IF;
  END IF;
  v_each_qty := p_requested_qty * v_conversion;

  INSERT INTO public.order_lines (order_id, sku_id, requested_qty, uom_level)
  VALUES (p_order_id, p_sku_id, v_each_qty, p_uom_level)
  ON CONFLICT (order_id, sku_id) DO UPDATE
    SET requested_qty = public.order_lines.requested_qty + excluded.requested_qty,
        updated_at = now()
  RETURNING * INTO v_line;

  RETURN jsonb_build_object('success', true, 'order_line_id', v_line.id, 'requested_qty_each', v_line.requested_qty);
END;
$$;

-- Validates a draft order's lines (active SKU, correct client, positive qty)
-- and moves it to 'validated'. Returns a row-error array instead of raising,
-- same per-row-error convention as the Sprint 7 ASN CSV importer.
CREATE OR REPLACE FUNCTION public.validate_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
  v_errors text[] := '{}';
  v_row record;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found.', p_order_id USING ERRCODE = 'VP090';
  END IF;
  PERFORM public._require_order_member(v_order.organization_id);

  IF v_order.status <> 'draft' THEN
    RAISE EXCEPTION 'Only draft orders can be validated (current status: %).', v_order.status USING ERRCODE = 'VP091';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.order_lines WHERE order_id = p_order_id) THEN
    v_errors := v_errors || 'Order has no lines.';
  END IF;

  FOR v_row IN
    SELECT s.code, s.status AS sku_status, s.client_account_id, ol.requested_qty
    FROM public.order_lines ol JOIN public.skus s ON s.id = ol.sku_id
    WHERE ol.order_id = p_order_id
  LOOP
    IF v_row.sku_status <> 'active' THEN
      v_errors := v_errors || format('SKU %s is not active.', v_row.code);
    END IF;
    IF v_row.client_account_id <> v_order.client_account_id THEN
      v_errors := v_errors || format('SKU %s belongs to a different client.', v_row.code);
    END IF;
    IF v_row.requested_qty <= 0 THEN
      v_errors := v_errors || format('SKU %s has an invalid quantity.', v_row.code);
    END IF;
  END LOOP;

  IF cardinality(v_errors) > 0 THEN
    RETURN jsonb_build_object('success', false, 'errors', to_jsonb(v_errors));
  END IF;

  UPDATE public.orders SET status = 'validated', updated_at = now() WHERE id = p_order_id;
  RETURN jsonb_build_object('success', true);
END;
$$;

-- --------------------------------------------------------------------
-- 5. Dashboard RPCs — holds
-- --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.place_order_hold(
  p_order_id uuid,
  p_hold_type text,
  p_reason text,
  p_notes text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
  v_member_id uuid;
  v_hold public.order_holds;
  v_event_id uuid;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found.', p_order_id USING ERRCODE = 'VP092';
  END IF;
  PERFORM public._require_order_manager(v_order.organization_id);

  IF v_order.status IN ('cancelled', 'fulfilled') THEN
    RAISE EXCEPTION 'Cannot place a hold on a % order.', v_order.status USING ERRCODE = 'VP093';
  END IF;
  IF p_hold_type NOT IN ('credit', 'fraud', 'inventory', 'manual', 'compliance') THEN
    RAISE EXCEPTION 'Invalid hold type %.', p_hold_type USING ERRCODE = 'VP094';
  END IF;
  IF nullif(trim(p_reason), '') IS NULL THEN
    RAISE EXCEPTION 'A reason is required to place a hold.' USING ERRCODE = 'VP095';
  END IF;

  SELECT id INTO v_member_id FROM public.organization_members
  WHERE organization_id = v_order.organization_id AND user_id = auth.uid() AND is_active LIMIT 1;

  INSERT INTO public.order_holds (order_id, hold_type, reason, placed_by, notes, prior_status)
  VALUES (p_order_id, p_hold_type, trim(p_reason), v_member_id, p_notes, v_order.status)
  RETURNING * INTO v_hold;

  UPDATE public.orders SET status = 'held', updated_at = now() WHERE id = p_order_id;

  v_event_id := public._record_inventory_event(
    v_order.organization_id, v_order.facility_id, v_order.client_account_id,
    'order.hold_placed', 'order', p_order_id,
    jsonb_build_object('reason_code', p_hold_type, 'note', trim(p_reason)),
    auth.uid()
  );

  RETURN jsonb_build_object('success', true, 'hold_id', v_hold.id, 'event_id', v_event_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.release_order_hold(
  p_hold_id uuid,
  p_notes text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hold public.order_holds;
  v_order public.orders;
  v_member_id uuid;
  v_new_status text;
  v_event_id uuid;
BEGIN
  SELECT * INTO v_hold FROM public.order_holds WHERE id = p_hold_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hold % not found.', p_hold_id USING ERRCODE = 'VP096';
  END IF;
  IF v_hold.status = 'released' THEN
    RAISE EXCEPTION 'This hold has already been released.' USING ERRCODE = 'VP097';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = v_hold.order_id FOR UPDATE;
  PERFORM public._require_order_manager(v_order.organization_id);

  SELECT id INTO v_member_id FROM public.organization_members
  WHERE organization_id = v_order.organization_id AND user_id = auth.uid() AND is_active LIMIT 1;

  UPDATE public.order_holds
  SET status = 'released', released_by = v_member_id, released_at = now(),
      notes = coalesce(order_holds.notes || ' ', '') || '| released' || coalesce(': ' || p_notes, '')
  WHERE id = p_hold_id;

  -- Only restore the order's status once no other hold is still active, and
  -- restore to the earliest non-held prior_status (the real pre-hold state),
  -- not necessarily this hold's own prior_status (which could itself be 'held'
  -- if holds were stacked).
  IF NOT EXISTS (SELECT 1 FROM public.order_holds WHERE order_id = v_hold.order_id AND status = 'active') THEN
    SELECT prior_status INTO v_new_status
    FROM public.order_holds
    WHERE order_id = v_hold.order_id AND prior_status <> 'held'
    ORDER BY placed_at ASC LIMIT 1;
    UPDATE public.orders SET status = coalesce(v_new_status, 'validated'), updated_at = now() WHERE id = v_hold.order_id;
  END IF;

  v_event_id := public._record_inventory_event(
    v_order.organization_id, v_order.facility_id, v_order.client_account_id,
    'order.hold_released', 'order', v_hold.order_id,
    jsonb_build_object('reason_code', v_hold.hold_type, 'note', p_notes),
    auth.uid()
  );

  RETURN jsonb_build_object('success', true, 'event_id', v_event_id);
END;
$$;

-- --------------------------------------------------------------------
-- 6. Dashboard RPCs — allocation engine
-- --------------------------------------------------------------------

-- Allocates every open/short line of an order against available
-- inventory_balances at the order's facility, honoring the SKU's
-- rotation_rule and min_shelf_life_ship_days. Fully transactional: candidate
-- balance rows are locked with SELECT ... FOR UPDATE before being written, so
-- two concurrent allocate_order calls against the same scarce stock can never
-- both succeed in over-allocating it.
CREATE OR REPLACE FUNCTION public.allocate_order(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
  v_line record;
  v_sku public.skus;
  v_balance record;
  v_remaining numeric;
  v_take numeric;
  v_lines_result jsonb := '[]'::jsonb;
  v_all_full boolean := true;
  v_event_id uuid;
  v_final_status text;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found.', p_order_id USING ERRCODE = 'VP098';
  END IF;
  PERFORM public._require_order_manager(v_order.organization_id);

  IF v_order.status NOT IN ('validated', 'partially_allocated') THEN
    RAISE EXCEPTION 'Order must be validated before it can be allocated (current status: %).', v_order.status USING ERRCODE = 'VP099';
  END IF;
  IF EXISTS (SELECT 1 FROM public.order_holds WHERE order_id = p_order_id AND status = 'active') THEN
    RAISE EXCEPTION 'Order has an active hold; release it before allocating.' USING ERRCODE = 'VP100';
  END IF;

  FOR v_line IN
    SELECT ol.* FROM public.order_lines ol
    WHERE ol.order_id = p_order_id AND ol.status IN ('open', 'short')
    ORDER BY ol.created_at
    FOR UPDATE OF ol
  LOOP
    SELECT * INTO v_sku FROM public.skus WHERE id = v_line.sku_id;
    v_remaining := v_line.requested_qty - v_line.allocated_qty;

    FOR v_balance IN
      SELECT b.*, l.first_received_at, l.expiry_date
      FROM public.inventory_balances b
      LEFT JOIN public.lots l ON l.id = b.lot_id
      WHERE b.facility_id = v_order.facility_id
        AND b.sku_id = v_line.sku_id
        AND b.status = 'available'
        AND (
          (b.serial_id IS NOT NULL AND b.on_hand_qty = 1 AND b.allocated_qty = 0)
          OR (b.serial_id IS NULL AND (b.on_hand_qty - b.allocated_qty) > 0)
        )
        AND (
          v_sku.min_shelf_life_ship_days IS NULL
          OR v_order.requested_ship_date IS NULL
          OR l.expiry_date IS NULL
          OR l.expiry_date >= (v_order.requested_ship_date + make_interval(days => v_sku.min_shelf_life_ship_days))::date
        )
      ORDER BY
        CASE v_sku.rotation_rule WHEN 'fefo' THEN 0 WHEN 'lifo' THEN 2 ELSE 1 END,
        CASE WHEN v_sku.rotation_rule = 'fefo' THEN l.expiry_date END ASC NULLS LAST,
        CASE WHEN v_sku.rotation_rule IN ('fifo', 'customer_lot') THEN coalesce(l.first_received_at, b.created_at) END ASC NULLS LAST,
        CASE WHEN v_sku.rotation_rule = 'lifo' THEN coalesce(l.first_received_at, b.created_at) END DESC NULLS LAST,
        b.created_at ASC
      FOR UPDATE OF b
    LOOP
      EXIT WHEN v_remaining <= 0;

      IF v_balance.serial_id IS NOT NULL THEN
        UPDATE public.inventory_balances
        SET on_hand_qty = on_hand_qty - 1, allocated_qty = allocated_qty + 1, updated_at = now()
        WHERE id = v_balance.id AND on_hand_qty = 1 AND allocated_qty = 0;
        IF NOT FOUND THEN
          CONTINUE;
        END IF;
        v_take := 1;
      ELSE
        v_take := LEAST(v_remaining, v_balance.on_hand_qty - v_balance.allocated_qty);
        IF v_take <= 0 THEN
          CONTINUE;
        END IF;
        UPDATE public.inventory_balances
        SET allocated_qty = allocated_qty + v_take, updated_at = now()
        WHERE id = v_balance.id;
      END IF;

      INSERT INTO public.allocations (order_line_id, inventory_balance_id, lot_id, serial_id, quantity)
      VALUES (v_line.id, v_balance.id, v_balance.lot_id, v_balance.serial_id, v_take);

      v_remaining := v_remaining - v_take;
    END LOOP;

    UPDATE public.order_lines
    SET allocated_qty = v_line.requested_qty - v_remaining,
        status = CASE WHEN v_remaining <= 0 THEN 'allocated' ELSE 'short' END,
        updated_at = now()
    WHERE id = v_line.id;

    v_all_full := v_all_full AND (v_remaining <= 0);

    v_lines_result := v_lines_result || jsonb_build_array(jsonb_build_object(
      'order_line_id', v_line.id, 'sku_id', v_line.sku_id,
      'allocated_qty', v_line.requested_qty - v_remaining, 'short_qty', GREATEST(v_remaining, 0)
    ));
  END LOOP;

  -- Lines left untouched by this call (already fully allocated earlier) still
  -- count toward whether the order as a whole is complete.
  v_all_full := v_all_full AND NOT EXISTS (
    SELECT 1 FROM public.order_lines WHERE order_id = p_order_id AND status IN ('open', 'short')
  );
  v_final_status := CASE WHEN v_all_full THEN 'allocated' ELSE 'partially_allocated' END;

  UPDATE public.orders SET status = v_final_status, updated_at = now() WHERE id = p_order_id;

  v_event_id := public._record_inventory_event(
    v_order.organization_id, v_order.facility_id, v_order.client_account_id,
    'order.allocated', 'order', p_order_id,
    jsonb_build_object('order_id', p_order_id::text, 'status', v_final_status, 'lines', v_lines_result),
    auth.uid()
  );

  RETURN jsonb_build_object('success', true, 'status', v_final_status, 'event_id', v_event_id, 'lines', v_lines_result);
END;
$$;

-- Reverses one or all active allocations for an order (or a single line),
-- exactly undoing allocate_order's serial-transfer / non-serial-decrement
-- writes, and recomputes the order's status from its lines' resulting state.
CREATE OR REPLACE FUNCTION public.release_allocation(
  p_order_id uuid DEFAULT NULL,
  p_order_line_id uuid DEFAULT NULL,
  p_reason text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
  v_alloc record;
  v_count integer := 0;
  v_is_serial boolean;
  v_new_status text;
  v_event_id uuid;
BEGIN
  IF p_order_id IS NULL AND p_order_line_id IS NULL THEN
    RAISE EXCEPTION 'Provide an order or an order line to release.' USING ERRCODE = 'VP101';
  END IF;

  IF p_order_line_id IS NOT NULL THEN
    SELECT o.* INTO v_order FROM public.orders o
    JOIN public.order_lines ol ON ol.order_id = o.id
    WHERE ol.id = p_order_line_id FOR UPDATE OF o;
  ELSE
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.' USING ERRCODE = 'VP102';
  END IF;
  PERFORM public._require_order_manager(v_order.organization_id);

  FOR v_alloc IN
    SELECT a.* FROM public.allocations a
    JOIN public.order_lines ol ON ol.id = a.order_line_id
    WHERE a.status = 'active'
      AND (p_order_line_id IS NULL OR a.order_line_id = p_order_line_id)
      AND (p_order_id IS NULL OR ol.order_id = p_order_id)
    FOR UPDATE OF a
  LOOP
    SELECT serial_id IS NOT NULL INTO v_is_serial FROM public.inventory_balances WHERE id = v_alloc.inventory_balance_id;

    IF v_is_serial THEN
      UPDATE public.inventory_balances
      SET allocated_qty = allocated_qty - 1, on_hand_qty = on_hand_qty + 1, updated_at = now()
      WHERE id = v_alloc.inventory_balance_id;
    ELSE
      UPDATE public.inventory_balances
      SET allocated_qty = allocated_qty - v_alloc.quantity, updated_at = now()
      WHERE id = v_alloc.inventory_balance_id;
    END IF;

    UPDATE public.allocations SET status = 'released', released_at = now() WHERE id = v_alloc.id;

    UPDATE public.order_lines
    SET allocated_qty = GREATEST(allocated_qty - v_alloc.quantity, 0), status = 'open', updated_at = now()
    WHERE id = v_alloc.order_line_id;

    v_count := v_count + 1;
  END LOOP;

  IF v_count = 0 THEN
    RAISE EXCEPTION 'No active allocations found to release.' USING ERRCODE = 'VP103';
  END IF;

  IF EXISTS (SELECT 1 FROM public.order_lines WHERE order_id = v_order.id AND status IN ('allocated', 'short')) THEN
    IF EXISTS (SELECT 1 FROM public.order_lines WHERE order_id = v_order.id AND status IN ('open', 'short')) THEN
      v_new_status := 'partially_allocated';
    ELSE
      v_new_status := 'allocated';
    END IF;
  ELSE
    v_new_status := 'validated';
  END IF;
  UPDATE public.orders SET status = v_new_status, updated_at = now()
  WHERE id = v_order.id AND status IN ('allocated', 'partially_allocated');

  v_event_id := public._record_inventory_event(
    v_order.organization_id, v_order.facility_id, v_order.client_account_id,
    'order.allocation_released', 'order', v_order.id,
    jsonb_build_object('order_id', v_order.id::text, 'order_line_id', p_order_line_id::text, 'released_count', v_count, 'reason', p_reason),
    auth.uid()
  );

  RETURN jsonb_build_object('success', true, 'released_count', v_count, 'event_id', v_event_id);
END;
$$;

-- --------------------------------------------------------------------
-- 7. Grants
-- --------------------------------------------------------------------
REVOKE ALL ON FUNCTION public._require_order_member(uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public._require_order_manager(uuid) FROM public, anon, authenticated;

REVOKE ALL ON FUNCTION public.create_order(uuid, uuid, uuid, text, date, text) FROM public;
REVOKE ALL ON FUNCTION public.add_order_line(uuid, uuid, numeric, text) FROM public;
REVOKE ALL ON FUNCTION public.validate_order(uuid) FROM public;
REVOKE ALL ON FUNCTION public.place_order_hold(uuid, text, text, text) FROM public;
REVOKE ALL ON FUNCTION public.release_order_hold(uuid, text) FROM public;
REVOKE ALL ON FUNCTION public.allocate_order(uuid) FROM public;
REVOKE ALL ON FUNCTION public.release_allocation(uuid, uuid, text) FROM public;

GRANT EXECUTE ON FUNCTION public.create_order(uuid, uuid, uuid, text, date, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_order_line(uuid, uuid, numeric, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.validate_order(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.place_order_hold(uuid, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_order_hold(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.allocate_order(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_allocation(uuid, uuid, text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
