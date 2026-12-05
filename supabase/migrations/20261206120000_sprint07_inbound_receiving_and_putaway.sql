-- ==============================================================================
-- Migration: 20261206120000_sprint07_inbound_receiving_and_putaway.sql
-- Sprint 7: Inbound Receiving & Putaway
-- ==============================================================================
-- Adds ASNs, receipts and directed putaway on top of Sprint 5's inventory ledger
-- and Sprint 6's floor-session infrastructure.
--
--   * asns / asn_lines: dashboard-managed, plain RLS-protected tables (same
--     direct-insert pattern as skus/locations) — no RPC needed for basic CRUD
--     or CSV line import, which is a per-row TS loop in actions.ts exactly like
--     apps/web/src/app/dashboard/catalog/actions.ts's importCatalogCsvAction.
--   * receipts / receipt_lines / putaway_tasks: written only through the RPCs
--     below (direct INSERT/UPDATE/DELETE revoked from anon/authenticated) since
--     every write here needs atomicity or validation a plain RLS insert can't
--     give (quantity accumulation, over-receipt tolerance, idempotent replay,
--     OS&D computation).
--   * public.receive_into (Sprint 5) does the hard inventory work — lot
--     creation, serial insertion, balance/transaction writes — but never calls
--     _record_inventory_event, so it writes no warehouse_events row today
--     (confirmed: none of that file's 7 _record_inventory_event call sites fall
--     within receive_into's body). Per the "never edit applied migrations"
--     rule it is not touched here; floor_receive_line calls it and then writes
--     receipt.line_received itself.
--   * receive_into's serial upsert (ON CONFLICT ... DO UPDATE) does not reject
--     a serial number already active elsewhere — it silently resurrects it.
--     floor_receive_line checks public.serials + inventory_balances itself
--     before calling receive_into, to satisfy the PRD's "a serial already in
--     stock anywhere is rejected as a duplicate" acceptance criterion.
--   * No LPN-generation sequence or container-creation RPC existed before this
--     sprint; both are added here (org_lpn_counters, public.generate_lpn).
--   * The putaway suggestion engine (public.floor_putaway_suggest) is new
--     logic — nothing to reuse — built on Sprint 3's rich location model
--     (location_type, lane_rotation_rule, temperature_class,
--     mixed_sku_allowed/mixed_lot_allowed, receivable) which already existed
--     but was never read by any suggestion logic until now.
-- ==============================================================================

-- --------------------------------------------------------------------
-- 0. Register Sprint 7 event types
-- --------------------------------------------------------------------
INSERT INTO public.event_type_registry
  (event_type, version, description, entity_type, is_floor_event, consumers, payload_schema)
VALUES
  ('receipt.line_received', 1, 'A quantity of a SKU was received against a receipt at the dock.', 'receipt_line', true,
    ARRAY['inventory_projection', 'billing_capture'],
    '{"type":"object","required":["receipt_id","receipt_line_id","sku_id","quantity"],"properties":{"receipt_id":{"type":"string"},"receipt_line_id":{"type":"string"},"sku_id":{"type":"string"},"quantity":{"type":"number","exclusiveMinimum":0},"uom_level":{"type":"string"},"location_id":{"type":"string"},"container_id":{"type":"string"},"lpn":{"type":"string"}}}'),
  ('putaway.completed', 1, 'A received quantity was moved from the dock to its storage location.', 'putaway_task', true,
    ARRAY['inventory_projection'],
    '{"type":"object","required":["putaway_task_id","sku_id","to_location_id","quantity"],"properties":{"putaway_task_id":{"type":"string"},"sku_id":{"type":"string"},"from_location_id":{"type":"string"},"to_location_id":{"type":"string"},"suggested_location_id":{"type":"string"},"quantity":{"type":"number","exclusiveMinimum":0}}}'),
  ('receipt.closed', 1, 'A receipt was closed with its over/short/damaged discrepancy summary.', 'receipt', false,
    ARRAY['notifications', 'billing_capture'],
    '{"type":"object","required":["receipt_id"],"properties":{"receipt_id":{"type":"string"},"asn_id":{"type":"string"},"over_qty":{"type":"number"},"short_qty":{"type":"number"},"exception_count":{"type":"number"}}}')
ON CONFLICT (event_type, version) DO UPDATE
  SET description    = EXCLUDED.description,
      entity_type    = EXCLUDED.entity_type,
      is_floor_event = EXCLUDED.is_floor_event,
      consumers      = EXCLUDED.consumers,
      payload_schema = EXCLUDED.payload_schema;

-- --------------------------------------------------------------------
-- 1. ASNs (dashboard-managed; direct RLS CRUD, no RPC)
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.asns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  facility_id uuid NOT NULL REFERENCES public.facilities(id) ON DELETE CASCADE,
  client_account_id uuid NOT NULL REFERENCES public.client_accounts(id) ON DELETE CASCADE,
  reference_number text NOT NULL,
  carrier text,
  expected_arrival date,
  status text NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'expected', 'checked_in', 'receiving', 'closed', 'cancelled')
  ),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_asn_org_reference UNIQUE (organization_id, reference_number)
);

CREATE INDEX IF NOT EXISTS idx_asns_facility ON public.asns(facility_id);
CREATE INDEX IF NOT EXISTS idx_asns_client ON public.asns(client_account_id);
CREATE INDEX IF NOT EXISTS idx_asns_status ON public.asns(organization_id, status);

COMMENT ON TABLE public.asns IS
  'Advance Shipping Notices. Created and edited directly by the dashboard (RLS-protected), same pattern as skus/locations.';

ALTER TABLE public.asns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members can view ASNs" ON public.asns;
CREATE POLICY "Members can view ASNs" ON public.asns
  FOR SELECT TO authenticated
  USING (public.get_user_role(organization_id) IS NOT NULL);

DROP POLICY IF EXISTS "Ops managers and above can manage ASNs" ON public.asns;
CREATE POLICY "Ops managers and above can manage ASNs" ON public.asns
  FOR ALL TO authenticated
  USING (public.get_user_role(organization_id) IN ('owner', 'admin', 'ops_manager', 'supervisor'))
  WITH CHECK (public.get_user_role(organization_id) IN ('owner', 'admin', 'ops_manager', 'supervisor'));

CREATE TABLE IF NOT EXISTS public.asn_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asn_id uuid NOT NULL REFERENCES public.asns(id) ON DELETE CASCADE,
  sku_id uuid NOT NULL REFERENCES public.skus(id) ON DELETE CASCADE,
  expected_qty numeric NOT NULL CHECK (expected_qty > 0),
  uom_level text NOT NULL DEFAULT 'each' CHECK (uom_level IN ('each', 'inner', 'case', 'pallet')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_asn_lines_asn ON public.asn_lines(asn_id);
CREATE INDEX IF NOT EXISTS idx_asn_lines_sku ON public.asn_lines(sku_id);

ALTER TABLE public.asn_lines ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members can view ASN lines" ON public.asn_lines;
CREATE POLICY "Members can view ASN lines" ON public.asn_lines
  FOR SELECT TO authenticated
  USING (public.get_user_role((SELECT organization_id FROM public.asns WHERE id = asn_id)) IS NOT NULL);

DROP POLICY IF EXISTS "Ops managers and above can manage ASN lines" ON public.asn_lines;
CREATE POLICY "Ops managers and above can manage ASN lines" ON public.asn_lines
  FOR ALL TO authenticated
  USING (public.get_user_role((SELECT organization_id FROM public.asns WHERE id = asn_id)) IN ('owner', 'admin', 'ops_manager', 'supervisor'))
  WITH CHECK (public.get_user_role((SELECT organization_id FROM public.asns WHERE id = asn_id)) IN ('owner', 'admin', 'ops_manager', 'supervisor'));

-- --------------------------------------------------------------------
-- 2. Receipts / Receipt Lines / Putaway Tasks (RPC-written only)
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  facility_id uuid NOT NULL REFERENCES public.facilities(id) ON DELETE CASCADE,
  client_account_id uuid REFERENCES public.client_accounts(id) ON DELETE SET NULL,
  asn_id uuid REFERENCES public.asns(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opened_at timestamptz NOT NULL DEFAULT now(),
  opened_by uuid REFERENCES public.organization_members(id) ON DELETE SET NULL,
  closed_at timestamptz,
  closed_by uuid, -- auth/profiles id of the dashboard user who closed it (no FK, same convention as inventory_adjustments.approved_by)
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_receipts_facility ON public.receipts(facility_id);
CREATE INDEX IF NOT EXISTS idx_receipts_asn ON public.receipts(asn_id);
CREATE INDEX IF NOT EXISTS idx_receipts_status ON public.receipts(organization_id, status);

ALTER TABLE public.receipts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members can view receipts" ON public.receipts;
CREATE POLICY "Members can view receipts" ON public.receipts
  FOR SELECT TO authenticated
  USING (public.get_user_role(organization_id) IS NOT NULL);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.receipts FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.receipt_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL REFERENCES public.receipts(id) ON DELETE CASCADE,
  asn_line_id uuid REFERENCES public.asn_lines(id) ON DELETE SET NULL,
  sku_id uuid NOT NULL REFERENCES public.skus(id) ON DELETE CASCADE,
  lot_id uuid REFERENCES public.lots(id) ON DELETE SET NULL,
  expected_qty numeric,
  received_qty numeric NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  uom_level text NOT NULL DEFAULT 'each' CHECK (uom_level IN ('each', 'inner', 'case', 'pallet')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'exception', 'closed')),
  exception_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_receipt_line_sku UNIQUE (receipt_id, sku_id)
);

CREATE INDEX IF NOT EXISTS idx_receipt_lines_receipt ON public.receipt_lines(receipt_id);
CREATE INDEX IF NOT EXISTS idx_receipt_lines_sku ON public.receipt_lines(sku_id);

ALTER TABLE public.receipt_lines ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members can view receipt lines" ON public.receipt_lines;
CREATE POLICY "Members can view receipt lines" ON public.receipt_lines
  FOR SELECT TO authenticated
  USING (public.get_user_role((SELECT organization_id FROM public.receipts WHERE id = receipt_id)) IS NOT NULL);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.receipt_lines FROM anon, authenticated;

COMMENT ON TABLE public.receipt_lines IS
  'One row per (receipt, sku): received_qty accumulates across repeated floor_receive_line calls. Multi-lot receiving against one SKU keeps only the first-seen lot here for the summary; the full per-lot trail lives in inventory_transactions/lots.';

CREATE TABLE IF NOT EXISTS public.putaway_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  facility_id uuid NOT NULL REFERENCES public.facilities(id) ON DELETE CASCADE,
  receipt_line_id uuid REFERENCES public.receipt_lines(id) ON DELETE SET NULL,
  sku_id uuid NOT NULL REFERENCES public.skus(id) ON DELETE CASCADE,
  lot_id uuid REFERENCES public.lots(id) ON DELETE SET NULL,
  container_id uuid REFERENCES public.containers(id) ON DELETE SET NULL,
  quantity numeric NOT NULL CHECK (quantity > 0),
  from_location_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  suggested_location_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  suggestion_reason text,
  actual_location_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'skipped')),
  completed_at timestamptz,
  completed_by uuid REFERENCES public.organization_members(id) ON DELETE SET NULL,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_putaway_tasks_facility_status ON public.putaway_tasks(facility_id, status);
CREATE INDEX IF NOT EXISTS idx_putaway_tasks_receipt_line ON public.putaway_tasks(receipt_line_id);
CREATE INDEX IF NOT EXISTS idx_putaway_tasks_container ON public.putaway_tasks(container_id);

ALTER TABLE public.putaway_tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members can view putaway tasks" ON public.putaway_tasks;
CREATE POLICY "Members can view putaway tasks" ON public.putaway_tasks
  FOR SELECT TO authenticated
  USING (public.get_user_role(organization_id) IS NOT NULL);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.putaway_tasks FROM anon, authenticated;

-- --------------------------------------------------------------------
-- 3. LPN generation
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.org_lpn_counters (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  next_value bigint NOT NULL DEFAULT 1
);

ALTER TABLE public.org_lpn_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.org_lpn_counters FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.generate_lpn(p_organization_id uuid, p_facility_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_next bigint;
  v_prefix text;
BEGIN
  INSERT INTO public.org_lpn_counters (organization_id, next_value)
  VALUES (p_organization_id, 2)
  ON CONFLICT (organization_id) DO UPDATE
    SET next_value = public.org_lpn_counters.next_value + 1
  RETURNING next_value - 1 INTO v_next;

  SELECT COALESCE(NULLIF(short_code, ''), upper(left(replace(id::text, '-', ''), 4)))
  INTO v_prefix
  FROM public.facilities WHERE id = p_facility_id;

  RETURN 'LPN-' || COALESCE(v_prefix, 'FAC') || '-' || lpad(v_next::text, 6, '0');
END;
$$;

-- --------------------------------------------------------------------
-- 4. Dashboard RPCs
-- --------------------------------------------------------------------

-- Closes a receipt: blocks on any unresolved exception line, closes remaining
-- open lines, computes the over/short discrepancy summary, writes receipt.closed.
CREATE OR REPLACE FUNCTION public.close_receipt(
  p_receipt_id uuid,
  p_closed_by uuid,
  p_role text DEFAULT 'supervisor'
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_receipt public.receipts;
  v_over numeric := 0;
  v_short numeric := 0;
  v_exception_count integer;
  v_lines jsonb;
  v_event_id uuid;
BEGIN
  IF p_role NOT IN ('owner', 'admin', 'ops_manager', 'supervisor') THEN
    RAISE EXCEPTION 'Only supervisors and managers can close a receipt.' USING ERRCODE = 'VP070';
  END IF;

  SELECT * INTO v_receipt FROM public.receipts WHERE id = p_receipt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Receipt % not found.', p_receipt_id USING ERRCODE = 'VP071';
  END IF;
  IF v_receipt.status = 'closed' THEN
    RAISE EXCEPTION 'Receipt is already closed.' USING ERRCODE = 'VP072';
  END IF;

  SELECT count(*) INTO v_exception_count
  FROM public.receipt_lines WHERE receipt_id = p_receipt_id AND status = 'exception';
  IF v_exception_count > 0 THEN
    RAISE EXCEPTION 'Resolve % exception line(s) before closing this receipt.', v_exception_count USING ERRCODE = 'VP073';
  END IF;

  UPDATE public.receipt_lines SET status = 'closed', updated_at = now()
  WHERE receipt_id = p_receipt_id AND status = 'open';

  SELECT
    COALESCE(sum(GREATEST(received_qty - COALESCE(expected_qty, received_qty), 0)), 0),
    COALESCE(sum(GREATEST(COALESCE(expected_qty, received_qty) - received_qty, 0)), 0),
    COALESCE(jsonb_agg(jsonb_build_object(
      'sku_id', rl.sku_id,
      'sku_code', s.code,
      'sku_name', s.name,
      'expected_qty', rl.expected_qty,
      'received_qty', rl.received_qty,
      'variance', rl.received_qty - COALESCE(rl.expected_qty, rl.received_qty)
    )), '[]'::jsonb)
  INTO v_over, v_short, v_lines
  FROM public.receipt_lines rl
  JOIN public.skus s ON s.id = rl.sku_id
  WHERE rl.receipt_id = p_receipt_id;

  UPDATE public.receipts
  SET status = 'closed', closed_at = now(), closed_by = p_closed_by, updated_at = now()
  WHERE id = p_receipt_id;

  IF v_receipt.asn_id IS NOT NULL THEN
    UPDATE public.asns SET status = 'closed', updated_at = now() WHERE id = v_receipt.asn_id;
  END IF;

  v_event_id := public._record_inventory_event(
    v_receipt.organization_id, v_receipt.facility_id, v_receipt.client_account_id,
    'receipt.closed', 'receipt', p_receipt_id,
    jsonb_build_object(
      'receipt_id', p_receipt_id::text,
      'asn_id', v_receipt.asn_id::text,
      'over_qty', v_over,
      'short_qty', v_short,
      'exception_count', v_exception_count
    ),
    p_closed_by
  );

  RETURN jsonb_build_object(
    'success', true, 'event_id', v_event_id,
    'over_qty', v_over, 'short_qty', v_short, 'lines', v_lines
  );
END;
$$;

-- Supervisor resolves an over-receipt-tolerance exception, accepting it as-is.
CREATE OR REPLACE FUNCTION public.approve_receipt_exception(
  p_receipt_line_id uuid,
  p_reviewer_id uuid,
  p_role text DEFAULT 'supervisor',
  p_notes text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_line public.receipt_lines;
BEGIN
  IF p_role NOT IN ('owner', 'admin', 'ops_manager', 'supervisor') THEN
    RAISE EXCEPTION 'Only supervisors and managers can approve a receiving exception.' USING ERRCODE = 'VP074';
  END IF;

  SELECT * INTO v_line FROM public.receipt_lines WHERE id = p_receipt_line_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Receipt line % not found.', p_receipt_line_id USING ERRCODE = 'VP075';
  END IF;
  IF v_line.status <> 'exception' THEN
    RAISE EXCEPTION 'Receipt line is not in an exception state.' USING ERRCODE = 'VP076';
  END IF;

  UPDATE public.receipt_lines
  SET status = 'closed',
      exception_reason = COALESCE(exception_reason, '') || CASE WHEN p_notes IS NOT NULL THEN ' | approved: ' || p_notes ELSE ' | approved' END,
      updated_at = now()
  WHERE id = p_receipt_line_id;

  RETURN jsonb_build_object('success', true, 'receipt_line_id', p_receipt_line_id);
END;
$$;

-- --------------------------------------------------------------------
-- 5. Floor-session RPCs
-- --------------------------------------------------------------------

-- Resolves a scanned barcode/SKU code to full SKU detail for the receiving
-- flow. public.resolve_barcode (Sprint 4) is granted only to `authenticated`,
-- and floor_where_is_it only searches existing inventory_balances — neither
-- helps a worker receiving a SKU for the very first time, so this is a thin
-- floor-session-scoped wrapper over resolve_barcode, same pattern as
-- floor_resolve_location wrapping resolve_location_by_code in Sprint 6.
CREATE OR REPLACE FUNCTION public.floor_resolve_sku(
  p_session_token text,
  p_code text,
  p_client_account_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.floor_sessions := public._floor_session(p_session_token);
  v_row jsonb;
BEGIN
  SELECT to_jsonb(r) INTO v_row
  FROM public.resolve_barcode(v_session.organization_id, p_code, p_client_account_id) r
  LIMIT 1;
  RETURN v_row;
END;
$$;

-- Lists ASNs ready to receive against at a facility (checked_in or already
-- receiving), for the floor "start receiving" picker. asns is `authenticated`-
-- only via RLS, so floor sessions (anon) need this scoped wrapper.
CREATE OR REPLACE FUNCTION public.floor_list_open_asns(
  p_session_token text,
  p_facility_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.floor_sessions := public._floor_session(p_session_token);
  v_device public.floor_devices;
  v_facility_id uuid := p_facility_id;
  v_result jsonb;
BEGIN
  IF v_session.device_id IS NOT NULL THEN
    SELECT * INTO v_device FROM public.floor_devices WHERE id = v_session.device_id;
    v_facility_id := COALESCE(v_facility_id, v_device.facility_id);
  END IF;
  IF v_facility_id IS NULL THEN
    PERFORM public._event_error('facility_required', 'A facility is required to list ASNs', '22023');
  END IF;
  IF NOT public._member_has_facility(v_session.member_id, v_facility_id) THEN
    PERFORM public._event_error('scope_denied', 'You do not have access to this facility', '42501');
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', a.id,
    'reference_number', a.reference_number,
    'carrier', a.carrier,
    'expected_arrival', a.expected_arrival,
    'status', a.status,
    'client_name', c.name,
    'line_count', (SELECT count(*) FROM public.asn_lines al WHERE al.asn_id = a.id)
  ) ORDER BY a.expected_arrival NULLS LAST, a.created_at), '[]'::jsonb)
  INTO v_result
  FROM public.asns a
  JOIN public.client_accounts c ON c.id = a.client_account_id
  WHERE a.facility_id = v_facility_id AND a.status IN ('checked_in', 'receiving');

  RETURN v_result;
END;
$$;

-- Opens (or reuses) a receipt for a facility, optionally against an ASN.
CREATE OR REPLACE FUNCTION public.floor_open_receipt(
  p_session_token text,
  p_facility_id uuid DEFAULT NULL,
  p_asn_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.floor_sessions := public._floor_session(p_session_token);
  v_device public.floor_devices;
  v_facility_id uuid := p_facility_id;
  v_asn public.asns;
  v_receipt public.receipts;
BEGIN
  IF v_session.device_id IS NULL THEN
    PERFORM public._event_error('device_required', 'Floor receiving must come from a registered device', '42501');
  END IF;

  SELECT * INTO v_device FROM public.floor_devices WHERE id = v_session.device_id;
  IF v_device.retired_at IS NOT NULL THEN
    PERFORM public._event_error('device_retired', 'This device has been retired', '42501');
  ELSIF v_device.blocked_at IS NOT NULL THEN
    PERFORM public._event_error('device_blocked', 'This device has been blocked by a supervisor', '42501');
  ELSIF NOT v_device.is_authorized THEN
    PERFORM public._event_error('device_not_authorized', 'This device is waiting for a supervisor to authorize it', '42501');
  END IF;

  v_facility_id := COALESCE(v_facility_id, v_device.facility_id);
  IF v_facility_id IS NULL THEN
    PERFORM public._event_error('facility_required', 'Assign this device to a facility before receiving', '22023');
  END IF;
  IF NOT public._member_has_facility(v_session.member_id, v_facility_id) THEN
    PERFORM public._event_error('scope_denied', 'You do not have access to this facility', '42501');
  END IF;

  IF p_asn_id IS NOT NULL THEN
    SELECT * INTO v_asn FROM public.asns WHERE id = p_asn_id AND organization_id = v_session.organization_id;
    IF NOT FOUND THEN
      PERFORM public._event_error('asn_not_found', 'ASN not found', '22023');
    END IF;
    IF v_asn.status = 'closed' OR v_asn.status = 'cancelled' THEN
      PERFORM public._event_error('asn_closed', 'This ASN is closed or cancelled', '22023');
    END IF;

    SELECT * INTO v_receipt FROM public.receipts
    WHERE asn_id = p_asn_id AND status = 'open'
    LIMIT 1;

    IF NOT FOUND THEN
      INSERT INTO public.receipts (organization_id, facility_id, client_account_id, asn_id, opened_by)
      VALUES (v_session.organization_id, v_facility_id, v_asn.client_account_id, p_asn_id, v_session.member_id)
      RETURNING * INTO v_receipt;
      UPDATE public.asns SET status = 'receiving', updated_at = now() WHERE id = p_asn_id AND status <> 'receiving';
    END IF;
  ELSE
    INSERT INTO public.receipts (organization_id, facility_id, opened_by)
    VALUES (v_session.organization_id, v_facility_id, v_session.member_id)
    RETURNING * INTO v_receipt;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'receipt_id', v_receipt.id,
    'facility_id', v_receipt.facility_id,
    'asn_id', v_receipt.asn_id
  );
END;
$$;

-- Receives a quantity of a SKU into a receipt, at a dock/staging location,
-- optionally generating a new LPN container. Wraps receive_into and emits
-- receipt.line_received (which receive_into itself never does). Idempotent
-- on p_idempotency_key, same savepoint pattern as floor_move_inventory.
CREATE OR REPLACE FUNCTION public.floor_receive_line(
  p_session_token text,
  p_idempotency_key text,
  p_receipt_id uuid,
  p_sku_id uuid,
  p_location_id uuid,
  p_quantity numeric,
  p_uom_level text DEFAULT 'each',
  p_lot_number text DEFAULT NULL,
  p_mfg_date date DEFAULT NULL,
  p_expiry_date date DEFAULT NULL,
  p_serial_numbers text[] DEFAULT NULL,
  p_container_type text DEFAULT NULL,
  p_notes text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.floor_sessions := public._floor_session(p_session_token);
  v_device public.floor_devices;
  v_member public.organization_members;
  v_key text := nullif(trim(p_idempotency_key), '');
  v_existing_event uuid;
  v_receipt public.receipts;
  v_sku public.skus;
  v_conversion integer := 1;
  v_each_qty numeric;
  v_asn_line public.asn_lines;
  v_receipt_line public.receipt_lines;
  v_lpn text := NULL;
  v_container_id uuid := NULL;
  v_receive_result jsonb;
  v_event_id uuid;
  v_serial_item text;
  v_dup_serial text;
  v_putaway_id uuid;
BEGIN
  IF v_key IS NULL OR char_length(v_key) NOT BETWEEN 8 AND 200 THEN
    PERFORM public._event_error('invalid_idempotency_key', 'idempotency_key must be 8 to 200 characters', '22023');
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    PERFORM public._event_error('invalid_quantity', 'Quantity must be greater than zero', '22023');
  END IF;

  IF v_session.device_id IS NULL THEN
    PERFORM public._event_error('device_required', 'Floor receiving must come from a registered device', '42501');
  END IF;
  SELECT * INTO v_device FROM public.floor_devices WHERE id = v_session.device_id;
  IF v_device.retired_at IS NOT NULL THEN
    PERFORM public._event_error('device_retired', 'This device has been retired', '42501');
  ELSIF v_device.blocked_at IS NOT NULL THEN
    PERFORM public._event_error('device_blocked', 'This device has been blocked by a supervisor', '42501');
  ELSIF NOT v_device.is_authorized THEN
    PERFORM public._event_error('device_not_authorized', 'This device is waiting for a supervisor to authorize it', '42501');
  END IF;

  SELECT * INTO v_receipt FROM public.receipts WHERE id = p_receipt_id;
  IF NOT FOUND THEN
    PERFORM public._event_error('receipt_not_found', 'Receipt not found', '22023');
  END IF;
  IF v_receipt.status <> 'open' THEN
    PERFORM public._event_error('receipt_closed', 'This receipt is already closed', '22023');
  END IF;
  IF NOT public._member_has_facility(v_session.member_id, v_receipt.facility_id) THEN
    PERFORM public._event_error('scope_denied', 'You do not have access to this facility', '42501');
  END IF;

  -- Fast path: a sequential retry of an already-flushed scan.
  SELECT event_id INTO v_existing_event
  FROM public.event_idempotency_keys
  WHERE organization_id = v_session.organization_id AND idempotency_key = v_key;
  IF v_existing_event IS NOT NULL THEN
    RETURN jsonb_build_object('success', true, 'status', 'duplicate', 'event_id', v_existing_event);
  END IF;

  SELECT * INTO v_member FROM public.organization_members WHERE id = v_session.member_id;

  SELECT * INTO v_sku FROM public.skus WHERE id = p_sku_id;
  IF NOT FOUND THEN
    PERFORM public._event_error('sku_not_found', 'SKU not found', '22023');
  END IF;

  IF p_uom_level IS DISTINCT FROM 'each' THEN
    SELECT conversion_factor INTO v_conversion
    FROM public.sku_uoms WHERE sku_id = p_sku_id AND uom_level = p_uom_level;
    IF NOT FOUND THEN
      PERFORM public._event_error('uom_not_configured', format('%s has no %s packaging tier configured', v_sku.code, p_uom_level), '22023');
    END IF;
  END IF;
  v_each_qty := p_quantity * v_conversion;

  -- Serial duplicate check: receive_into's own upsert would silently resurrect
  -- an already-active serial instead of rejecting it (Sprint 5 gap — not fixed
  -- in place; checked here since this is new code, not an edit to receive_into).
  IF v_sku.tracking_class IN ('serial', 'lot_serial') AND p_serial_numbers IS NOT NULL THEN
    SELECT s.serial_number INTO v_dup_serial
    FROM public.serials s
    JOIN public.inventory_balances b ON b.serial_id = s.id
    WHERE s.client_account_id = v_sku.client_account_id
      AND s.sku_id = p_sku_id
      AND s.serial_number = ANY(p_serial_numbers)
      AND (b.on_hand_qty > 0 OR b.allocated_qty > 0)
    LIMIT 1;
    IF v_dup_serial IS NOT NULL THEN
      PERFORM public._event_error('duplicate_serial', format('Serial %s is already in stock', v_dup_serial), '22023');
    END IF;
  END IF;

  IF p_container_type IS NOT NULL THEN
    v_lpn := public.generate_lpn(v_session.organization_id, v_receipt.facility_id);
    INSERT INTO public.containers (organization_id, facility_id, client_account_id, lpn, container_type, current_location_id)
    VALUES (v_session.organization_id, v_receipt.facility_id, v_receipt.client_account_id, v_lpn, p_container_type, p_location_id)
    RETURNING id INTO v_container_id;
  END IF;

  BEGIN
    v_receive_result := public.receive_into(
      v_receipt.facility_id, p_location_id, v_container_id, p_sku_id,
      p_lot_number, p_mfg_date, p_expiry_date, p_serial_numbers, v_each_qty, p_notes, v_member.user_id
    );

    SELECT * INTO v_receipt_line FROM public.receipt_lines
    WHERE receipt_id = p_receipt_id AND sku_id = p_sku_id
    FOR UPDATE;

    IF NOT FOUND THEN
      SELECT al.* INTO v_asn_line FROM public.asn_lines al
      WHERE al.asn_id = v_receipt.asn_id AND al.sku_id = p_sku_id
      LIMIT 1;

      INSERT INTO public.receipt_lines (receipt_id, asn_line_id, sku_id, lot_id, expected_qty, received_qty, uom_level)
      VALUES (p_receipt_id, v_asn_line.id, p_sku_id, (v_receive_result ->> 'lot_id')::uuid, v_asn_line.expected_qty, v_each_qty, p_uom_level)
      RETURNING * INTO v_receipt_line;
    ELSE
      UPDATE public.receipt_lines
      SET received_qty = received_qty + v_each_qty,
          lot_id = COALESCE(lot_id, (v_receive_result ->> 'lot_id')::uuid),
          updated_at = now()
      WHERE id = v_receipt_line.id
      RETURNING * INTO v_receipt_line;
    END IF;

    -- Over-receipt tolerance: 5% over the ASN-expected quantity needs supervisor sign-off.
    IF v_receipt_line.expected_qty IS NOT NULL
       AND v_receipt_line.received_qty > v_receipt_line.expected_qty * 1.05
       AND v_receipt_line.status <> 'exception' THEN
      UPDATE public.receipt_lines
      SET status = 'exception', exception_reason = 'Received quantity exceeds the 5% over-receipt tolerance'
      WHERE id = v_receipt_line.id
      RETURNING * INTO v_receipt_line;
    END IF;

    v_event_id := public._record_inventory_event(
      v_session.organization_id, v_receipt.facility_id, v_receipt.client_account_id,
      'receipt.line_received', 'receipt_line', v_receipt_line.id,
      jsonb_build_object(
        'receipt_id', p_receipt_id::text,
        'receipt_line_id', v_receipt_line.id::text,
        'sku_id', p_sku_id::text,
        'quantity', v_each_qty,
        'uom_level', p_uom_level,
        'location_id', p_location_id::text,
        'container_id', v_container_id::text,
        'lpn', v_lpn
      ),
      v_member.user_id
    );

    INSERT INTO public.event_idempotency_keys (organization_id, idempotency_key, event_id, occurred_at)
    VALUES (v_session.organization_id, v_key, v_event_id, now());

    INSERT INTO public.putaway_tasks (
      organization_id, facility_id, receipt_line_id, sku_id, lot_id, container_id, quantity, from_location_id
    ) VALUES (
      v_session.organization_id, v_receipt.facility_id, v_receipt_line.id, p_sku_id,
      (v_receive_result ->> 'lot_id')::uuid, v_container_id, v_each_qty, p_location_id
    ) RETURNING id INTO v_putaway_id;
  EXCEPTION WHEN unique_violation THEN
    SELECT event_id INTO v_existing_event
    FROM public.event_idempotency_keys
    WHERE organization_id = v_session.organization_id AND idempotency_key = v_key;
    IF v_existing_event IS NULL THEN
      RAISE;
    END IF;
    RETURN jsonb_build_object('success', true, 'status', 'duplicate', 'event_id', v_existing_event);
  END;

  UPDATE public.floor_devices SET last_active_at = now()
  WHERE id = v_session.device_id AND (last_active_at IS NULL OR last_active_at < now() - interval '1 minute');

  RETURN jsonb_build_object(
    'success', true, 'status', 'created', 'event_id', v_event_id,
    'receipt_line_id', v_receipt_line.id,
    'receipt_line_status', v_receipt_line.status,
    'putaway_task_id', v_putaway_id,
    'container_id', v_container_id,
    'lpn', v_lpn,
    'quantity_received_each', v_each_qty
  );
END;
$$;

-- Lists this facility's pending putaway tasks for a worker to pick up.
CREATE OR REPLACE FUNCTION public.floor_list_pending_putaway(
  p_session_token text,
  p_facility_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.floor_sessions := public._floor_session(p_session_token);
  v_device public.floor_devices;
  v_facility_id uuid := p_facility_id;
  v_result jsonb;
BEGIN
  IF v_session.device_id IS NOT NULL THEN
    SELECT * INTO v_device FROM public.floor_devices WHERE id = v_session.device_id;
    v_facility_id := COALESCE(v_facility_id, v_device.facility_id);
  END IF;
  IF v_facility_id IS NULL THEN
    PERFORM public._event_error('facility_required', 'A facility is required to list putaway tasks', '22023');
  END IF;
  IF NOT public._member_has_facility(v_session.member_id, v_facility_id) THEN
    PERFORM public._event_error('scope_denied', 'You do not have access to this facility', '42501');
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', pt.id,
    'sku_id', pt.sku_id,
    'sku_code', s.code,
    'sku_name', s.name,
    'lot_id', pt.lot_id,
    'lot_number', l.lot_number,
    'container_id', pt.container_id,
    'lpn', c.lpn,
    'quantity', pt.quantity,
    'from_location_id', pt.from_location_id,
    'from_location_code', fl.full_code,
    'created_at', pt.created_at
  ) ORDER BY pt.created_at), '[]'::jsonb)
  INTO v_result
  FROM public.putaway_tasks pt
  JOIN public.skus s ON s.id = pt.sku_id
  LEFT JOIN public.lots l ON l.id = pt.lot_id
  LEFT JOIN public.containers c ON c.id = pt.container_id
  LEFT JOIN public.locations fl ON fl.id = pt.from_location_id
  WHERE pt.facility_id = v_facility_id AND pt.status = 'pending';

  RETURN v_result;
END;
$$;

-- Suggests one storage location for a pending putaway task:
--   1. an existing location already holding the same SKU/lot with room,
--      respecting mixed_sku/mixed_lot and temperature class, and bulk-lane
--      rotation (a fifo_drive_through lane already holding stock is preferred
--      so the newest pallet queues behind the oldest);
--   2. an empty receivable location matching the SKU's temperature class;
--   3. any other empty receivable location in the facility as a last resort.
CREATE OR REPLACE FUNCTION public.floor_putaway_suggest(
  p_session_token text,
  p_putaway_task_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.floor_sessions := public._floor_session(p_session_token);
  v_task public.putaway_tasks;
  v_sku public.skus;
  v_loc public.locations;
  v_reason text;
BEGIN
  SELECT * INTO v_task FROM public.putaway_tasks WHERE id = p_putaway_task_id;
  IF NOT FOUND THEN
    PERFORM public._event_error('putaway_task_not_found', 'Putaway task not found', '22023');
  END IF;
  IF NOT public._member_has_facility(v_session.member_id, v_task.facility_id) THEN
    PERFORM public._event_error('scope_denied', 'You do not have access to this facility', '42501');
  END IF;
  IF v_task.status <> 'pending' THEN
    PERFORM public._event_error('putaway_task_not_pending', 'This putaway task is already completed or skipped', '22023');
  END IF;

  SELECT * INTO v_sku FROM public.skus WHERE id = v_task.sku_id;

  -- 1. An existing balance of the same sku/lot, in a location with room.
  SELECT l.* INTO v_loc
  FROM public.inventory_balances b
  JOIN public.locations l ON l.id = b.location_id
  WHERE b.facility_id = v_task.facility_id
    AND b.sku_id = v_task.sku_id
    AND (v_task.lot_id IS NULL OR b.lot_id = v_task.lot_id)
    AND b.on_hand_qty > 0
    AND l.id IS DISTINCT FROM v_task.from_location_id
    AND l.active AND l.receivable
    AND l.temperature_class = v_sku.temperature_class
    AND (l.mixed_sku_allowed OR NOT EXISTS (
      SELECT 1 FROM public.inventory_balances b2
      WHERE b2.location_id = l.id AND b2.on_hand_qty > 0 AND b2.sku_id <> v_task.sku_id
    ))
    AND (v_task.lot_id IS NULL OR l.mixed_lot_allowed OR NOT EXISTS (
      SELECT 1 FROM public.inventory_balances b3
      WHERE b3.location_id = l.id AND b3.on_hand_qty > 0 AND b3.lot_id IS DISTINCT FROM v_task.lot_id
    ))
  ORDER BY (l.lane_rotation_rule = 'fifo_drive_through') DESC, l.walk_sequence
  LIMIT 1;

  IF FOUND THEN
    v_reason := 'Same SKU already stored here';
  ELSE
    -- 2. An empty receivable location matching temperature class.
    SELECT l.* INTO v_loc
    FROM public.locations l
    WHERE l.facility_id = v_task.facility_id
      AND l.id IS DISTINCT FROM v_task.from_location_id
      AND l.active AND l.receivable
      AND l.temperature_class = v_sku.temperature_class
      AND NOT EXISTS (SELECT 1 FROM public.inventory_balances b WHERE b.location_id = l.id AND b.on_hand_qty > 0)
    ORDER BY l.walk_sequence
    LIMIT 1;

    IF FOUND THEN
      v_reason := 'Empty bin matching storage requirements';
    ELSE
      -- 3. Any other empty receivable location in the facility.
      SELECT l.* INTO v_loc
      FROM public.locations l
      WHERE l.facility_id = v_task.facility_id
        AND l.id IS DISTINCT FROM v_task.from_location_id
        AND l.active AND l.receivable
        AND NOT EXISTS (SELECT 1 FROM public.inventory_balances b WHERE b.location_id = l.id AND b.on_hand_qty > 0)
      ORDER BY l.walk_sequence
      LIMIT 1;
      v_reason := 'Overflow — no matching empty bin found';
    END IF;
  END IF;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', true, 'suggested_location_id', NULL, 'reason', 'No available location found; choose one manually');
  END IF;

  UPDATE public.putaway_tasks
  SET suggested_location_id = v_loc.id, suggestion_reason = v_reason
  WHERE id = p_putaway_task_id;

  RETURN jsonb_build_object(
    'success', true,
    'suggested_location_id', v_loc.id,
    'full_code', v_loc.full_code,
    'human_path', v_loc.human_path,
    'reason', v_reason
  );
END;
$$;

-- Executes a putaway: moves the received quantity (or whole container) from
-- its dock location to the chosen location, marks the task complete, writes
-- putaway.completed. Idempotent on p_idempotency_key.
CREATE OR REPLACE FUNCTION public.floor_putaway_complete(
  p_session_token text,
  p_idempotency_key text,
  p_putaway_task_id uuid,
  p_actual_location_id uuid,
  p_notes text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.floor_sessions := public._floor_session(p_session_token);
  v_member public.organization_members;
  v_key text := nullif(trim(p_idempotency_key), '');
  v_existing_event uuid;
  v_task public.putaway_tasks;
  v_lpn text;
  v_move_result jsonb;
  v_event_id uuid;
BEGIN
  IF v_key IS NULL OR char_length(v_key) NOT BETWEEN 8 AND 200 THEN
    PERFORM public._event_error('invalid_idempotency_key', 'idempotency_key must be 8 to 200 characters', '22023');
  END IF;

  SELECT * INTO v_task FROM public.putaway_tasks WHERE id = p_putaway_task_id;
  IF NOT FOUND THEN
    PERFORM public._event_error('putaway_task_not_found', 'Putaway task not found', '22023');
  END IF;
  IF NOT public._member_has_facility(v_session.member_id, v_task.facility_id) THEN
    PERFORM public._event_error('scope_denied', 'You do not have access to this facility', '42501');
  END IF;

  SELECT event_id INTO v_existing_event
  FROM public.event_idempotency_keys
  WHERE organization_id = v_session.organization_id AND idempotency_key = v_key;
  IF v_existing_event IS NOT NULL THEN
    RETURN jsonb_build_object('success', true, 'status', 'duplicate', 'event_id', v_existing_event);
  END IF;

  IF v_task.status <> 'pending' THEN
    PERFORM public._event_error('putaway_task_not_pending', 'This putaway task is already completed or skipped', '22023');
  END IF;

  SELECT * INTO v_member FROM public.organization_members WHERE id = v_session.member_id;

  BEGIN
    IF v_task.container_id IS NOT NULL THEN
      SELECT lpn INTO v_lpn FROM public.containers WHERE id = v_task.container_id;
      v_move_result := public.move_container(v_lpn, p_actual_location_id, NULL, p_notes, v_member.user_id);
    ELSE
      v_move_result := public.move_inventory(
        v_task.facility_id, v_task.from_location_id, NULL,
        p_actual_location_id, NULL,
        v_task.sku_id, v_task.lot_id, NULL, v_task.quantity,
        'available', 'putaway', p_notes, v_member.user_id
      );
    END IF;

    UPDATE public.putaway_tasks
    SET status = 'completed', actual_location_id = p_actual_location_id,
        completed_at = now(), completed_by = v_session.member_id, notes = p_notes
    WHERE id = p_putaway_task_id;

    v_event_id := public._record_inventory_event(
      v_session.organization_id, v_task.facility_id, NULL,
      'putaway.completed', 'putaway_task', p_putaway_task_id,
      jsonb_build_object(
        'putaway_task_id', p_putaway_task_id::text,
        'sku_id', v_task.sku_id::text,
        'from_location_id', v_task.from_location_id::text,
        'to_location_id', p_actual_location_id::text,
        'suggested_location_id', v_task.suggested_location_id::text,
        'quantity', v_task.quantity
      ),
      v_member.user_id
    );

    INSERT INTO public.event_idempotency_keys (organization_id, idempotency_key, event_id, occurred_at)
    VALUES (v_session.organization_id, v_key, v_event_id, now());
  EXCEPTION WHEN unique_violation THEN
    SELECT event_id INTO v_existing_event
    FROM public.event_idempotency_keys
    WHERE organization_id = v_session.organization_id AND idempotency_key = v_key;
    IF v_existing_event IS NULL THEN
      RAISE;
    END IF;
    RETURN jsonb_build_object('success', true, 'status', 'duplicate', 'event_id', v_existing_event);
  END;

  RETURN jsonb_build_object('success', true, 'status', 'created', 'event_id', v_event_id, 'move_result', v_move_result);
END;
$$;

-- --------------------------------------------------------------------
-- 6. Grants
-- --------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.generate_lpn(uuid, uuid) FROM public, anon, authenticated;

REVOKE ALL ON FUNCTION public.close_receipt(uuid, uuid, text) FROM public;
REVOKE ALL ON FUNCTION public.approve_receipt_exception(uuid, uuid, text, text) FROM public;
GRANT EXECUTE ON FUNCTION public.close_receipt(uuid, uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.approve_receipt_exception(uuid, uuid, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.floor_resolve_sku(text, text, uuid) FROM public;
REVOKE ALL ON FUNCTION public.floor_list_open_asns(text, uuid) FROM public;
REVOKE ALL ON FUNCTION public.floor_open_receipt(text, uuid, uuid) FROM public;
REVOKE ALL ON FUNCTION public.floor_receive_line(text, text, uuid, uuid, uuid, numeric, text, text, date, date, text[], text, text) FROM public;
REVOKE ALL ON FUNCTION public.floor_list_pending_putaway(text, uuid) FROM public;
REVOKE ALL ON FUNCTION public.floor_putaway_suggest(text, uuid) FROM public;
REVOKE ALL ON FUNCTION public.floor_putaway_complete(text, text, uuid, uuid, text) FROM public;

GRANT EXECUTE ON FUNCTION public.floor_resolve_sku(text, text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.floor_list_open_asns(text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.floor_open_receipt(text, uuid, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.floor_receive_line(text, text, uuid, uuid, uuid, numeric, text, text, date, date, text[], text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.floor_list_pending_putaway(text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.floor_putaway_suggest(text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.floor_putaway_complete(text, text, uuid, uuid, text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
