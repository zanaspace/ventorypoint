-- ==============================================================================
-- Migration: 20261205120000_sprint06_floor_workspace.sql
-- Sprint 6: Web Floor Workspace (Scanning, Feedback, Printing)
-- ==============================================================================
-- Adds the backend a floor terminal needs beyond Sprint 2 (floor_sessions,
-- record_floor_event) and Sprint 5 (move_inventory, move_container, where_is_it):
--
--   * printers: per-facility label printer registry (Browser Print or PDF-only).
--   * floor_devices.station_type / default_printer_id: station binding.
--   * floor_monitoring_notices / floor_monitoring_acknowledgements: PRD 3.11.
--   * floor_move_inventory / floor_move_container: floor-session-scoped wrappers
--     around Sprint 5's move_inventory/move_container, which are granted only to
--     `authenticated` and have no client idempotency key of their own (their
--     internal _record_inventory_event always mints a fresh one) — so a replayed
--     offline-queue scan would double-move inventory without this wrapper.
--   * floor_where_is_it: a floor-session entry point for "Where Is It?" (PRD 3.9).
--     NOT a thin wrapper over public.where_is_it(): that function takes no
--     organization filter and searches inventory_balances across every tenant
--     when called with a null facility/client id. It is only reachable today by
--     an authenticated dashboard user passing an explicit facility_id, so it
--     hasn't been a live bug, but a floor-session RPC is a lower-trust surface
--     (badge+PIN, not Supabase Auth) and must not inherit that gap — so this is
--     reimplemented here with organization_id + facility-access scoping built in.
--     Flagged separately to the team; not fixed in place since that function is
--     out of this sprint's scope.
-- ==============================================================================

-- --------------------------------------------------------------------
-- 1. Printers
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.printers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  facility_id uuid NOT NULL REFERENCES public.facilities(id) ON DELETE CASCADE,
  name text NOT NULL,
  connector_type text NOT NULL DEFAULT 'browser_print',
  browser_print_name text,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'printers_connector_type_check') THEN
    ALTER TABLE public.printers
      ADD CONSTRAINT printers_connector_type_check
      CHECK (connector_type IN ('browser_print', 'pdf_only'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_printers_facility ON public.printers(facility_id);
CREATE INDEX IF NOT EXISTS idx_printers_org ON public.printers(organization_id);
-- At most one default printer per facility.
CREATE UNIQUE INDEX IF NOT EXISTS uq_printers_default_per_facility
  ON public.printers(facility_id) WHERE is_default;

COMMENT ON TABLE public.printers IS
  'Facility label printers. connector_type browser_print talks to Zebra Browser Print on the station; pdf_only always falls back to the browser print dialog.';

ALTER TABLE public.printers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members can view printers" ON public.printers;
CREATE POLICY "Members can view printers" ON public.printers
  FOR SELECT TO authenticated
  USING (public.get_user_role(organization_id) IS NOT NULL);

DROP POLICY IF EXISTS "Supervisors manage printers" ON public.printers;
CREATE POLICY "Supervisors manage printers" ON public.printers
  FOR ALL TO authenticated
  USING (public.get_user_role(organization_id) IN ('owner', 'admin', 'ops_manager', 'supervisor'))
  WITH CHECK (public.get_user_role(organization_id) IN ('owner', 'admin', 'ops_manager', 'supervisor'));

-- --------------------------------------------------------------------
-- 2. Station binding on floor_devices
-- --------------------------------------------------------------------
ALTER TABLE public.floor_devices
  ADD COLUMN IF NOT EXISTS station_type text NOT NULL DEFAULT 'generic',
  ADD COLUMN IF NOT EXISTS default_printer_id uuid REFERENCES public.printers(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'floor_devices_station_type_check') THEN
    ALTER TABLE public.floor_devices
      ADD CONSTRAINT floor_devices_station_type_check
      CHECK (station_type IN ('generic', 'receive', 'putaway', 'pick', 'pack', 'count', 'move'));
  END IF;
END $$;

COMMENT ON COLUMN public.floor_devices.station_type IS
  'Which floor flow this terminal is set up for (Sprint 6 §1.3 station binding). Distinct from device_type (hardware kind).';
COMMENT ON COLUMN public.floor_devices.default_printer_id IS
  'Printer this station prints labels to by default; reprintable per-screen with an explicit printer override.';

-- --------------------------------------------------------------------
-- 3. Worker monitoring notice (PRD 3.11)
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.floor_monitoring_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  facility_id uuid REFERENCES public.facilities(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1,
  body text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid
);

CREATE INDEX IF NOT EXISTS idx_floor_monitoring_notices_org ON public.floor_monitoring_notices(organization_id);

COMMENT ON TABLE public.floor_monitoring_notices IS
  'What is recorded at a floor terminal and why (scans, time per step, device, later cameras). facility_id null = organization-wide notice.';

CREATE TABLE IF NOT EXISTS public.floor_monitoring_acknowledgements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notice_id uuid NOT NULL REFERENCES public.floor_monitoring_notices(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES public.organization_members(id) ON DELETE CASCADE,
  device_id uuid REFERENCES public.floor_devices(id),
  acknowledged_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notice_id, member_id)
);

CREATE INDEX IF NOT EXISTS idx_floor_mon_ack_member ON public.floor_monitoring_acknowledgements(member_id);

ALTER TABLE public.floor_monitoring_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.floor_monitoring_acknowledgements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members can view monitoring notices" ON public.floor_monitoring_notices;
CREATE POLICY "Members can view monitoring notices" ON public.floor_monitoring_notices
  FOR SELECT TO authenticated
  USING (public.get_user_role(organization_id) IS NOT NULL);

DROP POLICY IF EXISTS "Managers manage monitoring notices" ON public.floor_monitoring_notices;
CREATE POLICY "Managers manage monitoring notices" ON public.floor_monitoring_notices
  FOR ALL TO authenticated
  USING (public.get_user_role(organization_id) IN ('owner', 'admin', 'ops_manager'))
  WITH CHECK (public.get_user_role(organization_id) IN ('owner', 'admin', 'ops_manager'));

DROP POLICY IF EXISTS "Managers can view acknowledgements" ON public.floor_monitoring_acknowledgements;
CREATE POLICY "Managers can view acknowledgements" ON public.floor_monitoring_acknowledgements
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.floor_monitoring_notices n
      WHERE n.id = notice_id AND public.get_user_role(n.organization_id) IN ('owner', 'admin', 'ops_manager', 'supervisor')
    )
  );

-- Acknowledgements are only ever written by the security-definer RPC below.
REVOKE INSERT, UPDATE, DELETE ON public.floor_monitoring_acknowledgements FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.floor_monitoring_notices FROM anon;

-- --------------------------------------------------------------------
-- 4. Floor-session RPCs
-- --------------------------------------------------------------------

-- Station + bound printer, for the /floor shell header.
CREATE OR REPLACE FUNCTION public.floor_get_station(p_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.floor_sessions := public._floor_session(p_session_token);
  v_result jsonb;
BEGIN
  SELECT jsonb_build_object(
    'device_id', d.id,
    'device_name', d.device_name,
    'station_type', d.station_type,
    'facility_id', d.facility_id,
    'facility_name', f.name,
    'is_authorized', d.is_authorized AND d.retired_at IS NULL,
    'is_blocked', d.blocked_at IS NOT NULL,
    'printer', CASE WHEN p.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id', p.id, 'name', p.name, 'connector_type', p.connector_type,
      'browser_print_name', p.browser_print_name) END,
    'active_notice', (
      SELECT jsonb_build_object('id', n.id, 'version', n.version, 'body', n.body)
      FROM public.floor_monitoring_notices n
      WHERE n.organization_id = v_session.organization_id
        AND n.is_active
        AND (n.facility_id IS NULL OR n.facility_id = d.facility_id)
        AND NOT EXISTS (
          SELECT 1 FROM public.floor_monitoring_acknowledgements a
          WHERE a.notice_id = n.id AND a.member_id = v_session.member_id
        )
      ORDER BY n.facility_id NULLS LAST, n.created_at DESC
      LIMIT 1
    )
  ) INTO v_result
  FROM public.floor_devices d
  LEFT JOIN public.printers p ON p.id = d.default_printer_id
  LEFT JOIN public.facilities f ON f.id = d.facility_id
  WHERE d.id = v_session.device_id;

  RETURN v_result;
END;
$$;

-- Records that the signed-in worker has seen and accepted the monitoring notice.
CREATE OR REPLACE FUNCTION public.floor_acknowledge_monitoring_notice(p_session_token text, p_notice_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.floor_sessions := public._floor_session(p_session_token);
  v_notice public.floor_monitoring_notices;
BEGIN
  SELECT * INTO v_notice FROM public.floor_monitoring_notices WHERE id = p_notice_id;
  IF v_notice.id IS NULL OR v_notice.organization_id <> v_session.organization_id THEN
    PERFORM public._event_error('scope_denied', 'Notice does not belong to your organization', '42501');
  END IF;

  INSERT INTO public.floor_monitoring_acknowledgements (notice_id, member_id, device_id)
  VALUES (p_notice_id, v_session.member_id, v_session.device_id)
  ON CONFLICT (notice_id, member_id) DO NOTHING;

  RETURN jsonb_build_object('success', true);
END;
$$;

-- Floor-session-scoped, idempotent wrapper around move_inventory (Sprint 5).
-- Mirrors _record_floor_event's device/facility checks, then mirrors
-- _insert_event's idempotency-key pattern: the move and the idempotency-key
-- insert share one implicit savepoint, so a losing concurrent replay rolls
-- back its balance/event side effects along with the failed key insert.
CREATE OR REPLACE FUNCTION public.floor_move_inventory(
  p_session_token text,
  p_idempotency_key text,
  p_from_location_id uuid,
  p_from_container_id uuid,
  p_to_location_id uuid,
  p_to_container_id uuid,
  p_sku_id uuid,
  p_lot_id uuid,
  p_serial_id uuid,
  p_quantity numeric,
  p_facility_id uuid DEFAULT NULL,
  p_status text DEFAULT 'available',
  p_reason text DEFAULT 'relocation',
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.floor_sessions := public._floor_session(p_session_token);
  v_device public.floor_devices;
  v_member public.organization_members;
  v_facility_id uuid := p_facility_id;
  v_key text := nullif(trim(p_idempotency_key), '');
  v_existing_event uuid;
  v_result jsonb;
BEGIN
  IF v_key IS NULL OR char_length(v_key) NOT BETWEEN 8 AND 200 THEN
    PERFORM public._event_error('invalid_idempotency_key', 'idempotency_key must be 8 to 200 characters', '22023');
  END IF;

  IF v_session.device_id IS NULL THEN
    PERFORM public._event_error('device_required', 'Floor moves must come from a registered device', '42501');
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
    PERFORM public._event_error('facility_required', 'Assign this device to a facility before moving inventory', '22023');
  END IF;
  IF NOT public._member_has_facility(v_session.member_id, v_facility_id) THEN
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

  BEGIN
    v_result := public.move_inventory(
      v_facility_id, p_from_location_id, p_from_container_id,
      p_to_location_id, p_to_container_id,
      p_sku_id, p_lot_id, p_serial_id, p_quantity,
      p_status, p_reason, p_notes, v_member.user_id
    );

    INSERT INTO public.event_idempotency_keys (organization_id, idempotency_key, event_id, occurred_at)
    VALUES (v_session.organization_id, v_key, (v_result ->> 'event_id')::uuid, now());
  EXCEPTION WHEN unique_violation THEN
    -- A concurrent replay won the race; this attempt's move/event rolls back
    -- with it (implicit savepoint around this BEGIN block).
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

  RETURN v_result || jsonb_build_object('status', 'created');
END;
$$;

-- Floor-session-scoped, idempotent wrapper around move_container (Sprint 5).
CREATE OR REPLACE FUNCTION public.floor_move_container(
  p_session_token text,
  p_idempotency_key text,
  p_lpn text,
  p_to_location_id uuid,
  p_to_parent_container_id uuid DEFAULT NULL,
  p_facility_id uuid DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.floor_sessions := public._floor_session(p_session_token);
  v_device public.floor_devices;
  v_member public.organization_members;
  v_facility_id uuid := p_facility_id;
  v_key text := nullif(trim(p_idempotency_key), '');
  v_existing_event uuid;
  v_result jsonb;
BEGIN
  IF v_key IS NULL OR char_length(v_key) NOT BETWEEN 8 AND 200 THEN
    PERFORM public._event_error('invalid_idempotency_key', 'idempotency_key must be 8 to 200 characters', '22023');
  END IF;

  IF v_session.device_id IS NULL THEN
    PERFORM public._event_error('device_required', 'Floor moves must come from a registered device', '42501');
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
    PERFORM public._event_error('facility_required', 'Assign this device to a facility before moving containers', '22023');
  END IF;
  IF NOT public._member_has_facility(v_session.member_id, v_facility_id) THEN
    PERFORM public._event_error('scope_denied', 'You do not have access to this facility', '42501');
  END IF;

  SELECT event_id INTO v_existing_event
  FROM public.event_idempotency_keys
  WHERE organization_id = v_session.organization_id AND idempotency_key = v_key;
  IF v_existing_event IS NOT NULL THEN
    RETURN jsonb_build_object('success', true, 'status', 'duplicate', 'event_id', v_existing_event);
  END IF;

  SELECT * INTO v_member FROM public.organization_members WHERE id = v_session.member_id;

  BEGIN
    v_result := public.move_container(p_lpn, p_to_location_id, p_to_parent_container_id, p_notes, v_member.user_id);

    INSERT INTO public.event_idempotency_keys (organization_id, idempotency_key, event_id, occurred_at)
    VALUES (v_session.organization_id, v_key, (v_result ->> 'event_id')::uuid, now());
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

  RETURN v_result || jsonb_build_object('status', 'created');
END;
$$;

-- Floor-session "Where Is It?" lookup (PRD 3.9) — organization- and
-- facility-access-scoped (see header note: NOT a wrapper over where_is_it()).
CREATE OR REPLACE FUNCTION public.floor_where_is_it(p_session_token text, p_query text, p_facility_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.floor_sessions := public._floor_session(p_session_token);
  v_member public.organization_members;
  v_q text := btrim(COALESCE(p_query, ''));
  v_results jsonb;
BEGIN
  IF p_facility_id IS NOT NULL AND NOT public._member_has_facility(v_session.member_id, p_facility_id) THEN
    PERFORM public._event_error('scope_denied', 'You do not have access to this facility', '42501');
  END IF;

  SELECT * INTO v_member FROM public.organization_members WHERE id = v_session.member_id;

  IF v_q = '' THEN
    RETURN jsonb_build_array();
  END IF;

  WITH matched_balances AS (
    SELECT
      b.id AS balance_id,
      b.status AS balance_status,
      b.on_hand_qty,
      b.allocated_qty,
      l.id AS location_id,
      l.full_code AS location_code,
      l.barcode AS location_barcode,
      l.human_path AS location_path,
      l.location_type,
      c.id AS container_id,
      c.lpn AS container_lpn,
      s.id AS sku_id,
      s.code AS sku_code,
      s.name AS sku_name,
      s.tracking_class,
      s.images AS sku_images,
      cl.id AS client_id,
      cl.name AS client_name,
      lt.id AS lot_id,
      lt.lot_number,
      lt.expiry_date,
      lt.expiry_status,
      sr.id AS serial_id,
      sr.serial_number
    FROM public.inventory_balances b
    JOIN public.locations l ON l.id = b.location_id
    JOIN public.skus s ON s.id = b.sku_id
    JOIN public.client_accounts cl ON cl.id = s.client_account_id
    LEFT JOIN public.containers c ON c.id = b.container_id
    LEFT JOIN public.lots lt ON lt.id = b.lot_id
    LEFT JOIN public.serials sr ON sr.id = b.serial_id
    WHERE (b.on_hand_qty > 0 OR b.allocated_qty > 0)
      AND b.organization_id = v_session.organization_id
      AND (v_member.all_facilities OR b.facility_id IN (
        SELECT facility_id FROM public.member_facility_access WHERE member_id = v_session.member_id
      ))
      AND (p_facility_id IS NULL OR b.facility_id = p_facility_id)
      AND (
        s.code ILIKE '%' || v_q || '%'
        OR s.name ILIKE '%' || v_q || '%'
        OR l.full_code ILIKE '%' || v_q || '%'
        OR l.barcode ILIKE '%' || v_q || '%'
        OR COALESCE(c.lpn, '') ILIKE '%' || v_q || '%'
        OR COALESCE(lt.lot_number, '') ILIKE '%' || v_q || '%'
        OR COALESCE(sr.serial_number, '') ILIKE '%' || v_q || '%'
        OR EXISTS (
          SELECT 1 FROM public.sku_barcodes sb
          WHERE sb.sku_id = s.id AND sb.barcode ILIKE '%' || v_q || '%'
        )
      )
    ORDER BY b.updated_at DESC
    LIMIT 50
  )
  SELECT jsonb_agg(to_jsonb(mb.*)) INTO v_results FROM matched_balances mb;

  RETURN COALESCE(v_results, jsonb_build_array());
END;
$$;

-- Floor-session location-code resolver. floor_where_is_it only surfaces
-- locations that already carry inventory, but Scan-to-Move's destination
-- scan is routinely an empty bin/shelf, so the Move flow needs a way to turn
-- a scanned code into a location_id regardless of whether it holds stock.
CREATE OR REPLACE FUNCTION public.floor_resolve_location(p_session_token text, p_code text, p_facility_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.floor_sessions := public._floor_session(p_session_token);
  v_device public.floor_devices;
  v_facility_id uuid := p_facility_id;
  v_location public.locations;
BEGIN
  IF v_session.device_id IS NULL THEN
    PERFORM public._event_error('device_required', 'This terminal is not registered', '42501');
  END IF;

  SELECT * INTO v_device FROM public.floor_devices WHERE id = v_session.device_id;
  v_facility_id := COALESCE(v_facility_id, v_device.facility_id);
  IF v_facility_id IS NULL THEN
    PERFORM public._event_error('facility_required', 'Assign this device to a facility first', '22023');
  END IF;
  IF NOT public._member_has_facility(v_session.member_id, v_facility_id) THEN
    PERFORM public._event_error('scope_denied', 'You do not have access to this facility', '42501');
  END IF;

  SELECT * INTO v_location FROM public.resolve_location_by_code(v_facility_id, p_code);
  IF v_location.id IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'id', v_location.id,
    'full_code', v_location.full_code,
    'barcode', v_location.barcode,
    'human_path', v_location.human_path,
    'location_type', v_location.location_type
  );
END;
$$;

-- --------------------------------------------------------------------
-- 5. Hardening: Sprint 5's inventory RPCs were never revoked from PUBLIC,
-- so (today, before this migration) `anon` — and not just `authenticated` —
-- can call move_inventory/move_container/etc. directly, bypassing floor
-- sessions entirely. Closing that here since it's directly adjacent to the
-- floor-session surface this sprint adds. This does not change behaviour for
-- any legitimate caller (the dashboard always calls as `authenticated`).
-- NOTE: this does not add organization/facility scoping *inside* those
-- functions — an authenticated member of one org can still invoke them
-- against another org's IDs. That is a separate, larger fix (checking
-- auth.uid()'s org/facility access inside each RPC body) flagged
-- separately; out of scope for a grants-only hardening pass.
-- --------------------------------------------------------------------
-- Must name anon explicitly: Supabase's default privileges grant EXECUTE on
-- new functions directly to anon/authenticated/service_role, not merely via
-- PUBLIC membership, so "FROM PUBLIC" alone does not revoke anon's access
-- (this is why event_write_api.sql's revokes name anon/authenticated directly).
REVOKE EXECUTE ON FUNCTION public.move_inventory(uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, numeric, text, text, text, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.move_container(text, uuid, uuid, text, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.adjust_inventory FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.approve_inventory_adjustment FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.reject_inventory_adjustment FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.change_inventory_status FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.receive_into FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.where_is_it(text, uuid, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_item_timeline FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.evaluate_expiry_statuses FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.reconcile_inventory_balances FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.move_inventory(uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, numeric, text, text, text, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.move_container(text, uuid, uuid, text, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.adjust_inventory TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.approve_inventory_adjustment TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reject_inventory_adjustment TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.change_inventory_status TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.receive_into TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.where_is_it(text, uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_item_timeline TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.evaluate_expiry_statuses TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reconcile_inventory_balances TO authenticated, service_role;

-- --------------------------------------------------------------------
-- 6. Grants (this sprint's own floor-session RPCs)
-- --------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.floor_get_station(text) FROM public;
REVOKE ALL ON FUNCTION public.floor_acknowledge_monitoring_notice(text, uuid) FROM public;
REVOKE ALL ON FUNCTION public.floor_move_inventory(text, text, uuid, uuid, uuid, uuid, uuid, uuid, uuid, numeric, uuid, text, text, text) FROM public;
REVOKE ALL ON FUNCTION public.floor_move_container(text, text, text, uuid, uuid, uuid, text) FROM public;
REVOKE ALL ON FUNCTION public.floor_where_is_it(text, text, uuid) FROM public;
REVOKE ALL ON FUNCTION public.floor_resolve_location(text, text, uuid) FROM public;

GRANT EXECUTE ON FUNCTION public.floor_get_station(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.floor_acknowledge_monitoring_notice(text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.floor_move_inventory(text, text, uuid, uuid, uuid, uuid, uuid, uuid, uuid, numeric, uuid, text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.floor_move_container(text, text, text, uuid, uuid, uuid, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.floor_where_is_it(text, text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.floor_resolve_location(text, text, uuid) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
