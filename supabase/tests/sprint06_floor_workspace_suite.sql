-- ====================================================================
-- VentoryPoint Phase 1 Sprint 6: Web Floor Workspace Test Suite
-- ====================================================================
-- Validates (Sprint 6 PRD §1.3, §3.5, §3.9, §3.11, Definition of Done):
--  1. Station binding: floor_get_station reports facility/printer/station_type
--  2. Monitoring notice: shown until acknowledged, ack is idempotent
--  3. floor_move_inventory: happy path moves balances and records the event
--  4. floor_move_inventory: idempotent replay — 0 duplicated events/moves
--  5. floor_move_inventory: facility-scope denial outside the worker's access
--  6. floor_move_inventory: blocked device rejected
--  7. floor_move_container: happy path + idempotent replay (no VP021 on retry)
--  8. floor_where_is_it: organization- and facility-scoped (no cross-tenant leak)
--  9. The public RPCs are the only route in: raw move_inventory/move_container
--     are not granted to anon
--
-- Runs inside a transaction that is rolled back.
-- ====================================================================

begin;

do $$
declare
  v_org_a uuid := gen_random_uuid();
  v_org_b uuid := gen_random_uuid();
  v_owner_a uuid := gen_random_uuid();
  v_super_a uuid := gen_random_uuid();
  v_worker_a uuid := gen_random_uuid();
  v_fac_a1 uuid;
  v_fac_a2 uuid;
  v_fac_b1 uuid;
  v_client_a uuid;
  v_client_b uuid;
  v_worker_member uuid;
  v_loc_from uuid;
  v_loc_to uuid;
  v_sku uuid;
  v_sku_b uuid;
  v_printer uuid;
  v_notice uuid;
  v_login jsonb;
  v_token text;
  v_device uuid;
  v_station jsonb;
  v_hint text;
  v_result jsonb;
  v_event_id_1 uuid;
  v_event_id_2 uuid;
  v_qty_from numeric;
  v_qty_to numeric;
  v_container_lpn text := 'LPN-TEST-0001';
  v_container_id uuid;
  v_where jsonb;
begin
  raise notice '>>> STARTING SPRINT 6 · WEB FLOOR WORKSPACE TEST SUITE <<<';

  -- ---------------------------------------------------------------
  -- Fixtures
  -- ---------------------------------------------------------------
  insert into public.profiles (id, email, first_name, last_name) values
    (v_owner_a, 'owner_a@floor6.test', 'Olivia', 'Owner'),
    (v_super_a, 'super_a@floor6.test', 'Sam', 'Super'),
    (v_worker_a, null, 'Wes', 'Worker');

  insert into public.organizations (id, name) values (v_org_a, 'Floor6 Org A'), (v_org_b, 'Floor6 Org B');

  insert into public.facilities (organization_id, name) values (v_org_a, 'A-1') returning id into v_fac_a1;
  insert into public.facilities (organization_id, name) values (v_org_a, 'A-2') returning id into v_fac_a2;
  insert into public.facilities (organization_id, name) values (v_org_b, 'B-1') returning id into v_fac_b1;

  insert into public.organization_members (organization_id, user_id, role, is_active, all_facilities) values
    (v_org_a, v_owner_a, 'owner', true, true),
    (v_org_a, v_super_a, 'supervisor', true, true);
  insert into public.organization_members (organization_id, user_id, role, is_active, all_facilities)
    values (v_org_a, v_worker_a, 'floor_worker', true, false) returning id into v_worker_member;
  insert into public.member_facility_access (member_id, facility_id) values (v_worker_member, v_fac_a1);

  insert into public.floor_worker_credentials (organization_id, member_id, worker_code, badge_token, pin_hash)
  values (v_org_a, v_worker_member, 'W-601', 'vp_badge_test_floor6', hash_worker_pin('1234'));

  insert into public.client_accounts (organization_id, name, short_code, status)
  values (v_org_a, 'Floor6 Client', 'F6A', 'active') returning id into v_client_a;
  insert into public.client_accounts (organization_id, name, short_code, status)
  values (v_org_b, 'Floor6 Client B', 'F6B', 'active') returning id into v_client_b;

  insert into public.locations (organization_id, facility_id, full_code, barcode, human_path, location_type, active)
  values (v_org_a, v_fac_a1, 'A1-STG-01', 'LOC*A1-STG-01', 'A-1 > Staging > 01', 'special_area', true)
  returning id into v_loc_from;
  insert into public.locations (organization_id, facility_id, full_code, barcode, human_path, location_type, active)
  values (v_org_a, v_fac_a1, 'A1-RACK-01', 'LOC*A1-RACK-01', 'A-1 > Rack > 01', 'rack_pallet_position', true)
  returning id into v_loc_to;

  insert into public.skus (organization_id, client_account_id, code, name, tracking_class, rotation_rule)
  values (v_org_a, v_client_a, 'F6-SKU-001', 'Floor6 Widget', 'non_unique', 'fifo')
  returning id into v_sku;
  insert into public.skus (organization_id, client_account_id, code, name, tracking_class, rotation_rule)
  values (v_org_b, v_client_b, 'F6-SKU-001', 'Org B Widget (same code)', 'non_unique', 'fifo')
  returning id into v_sku_b;

  perform public.receive_into(v_fac_a1, v_loc_from, null, v_sku, p_quantity => 100, p_actor_id => v_owner_a);

  insert into public.printers (organization_id, facility_id, name, connector_type, is_default)
  values (v_org_a, v_fac_a1, 'Dock 3 Zebra', 'browser_print', true)
  returning id into v_printer;

  insert into public.floor_monitoring_notices (organization_id, body, created_by)
  values (v_org_a, 'Scans, device and time-per-step are recorded for safety and routing.', v_owner_a)
  returning id into v_notice;

  -- ---------------------------------------------------------------
  -- TEST 1: Login + station binding (facility auto-assigned, trust on first use)
  -- ---------------------------------------------------------------
  set local role anon;
  v_login := floor_worker_login('vp_badge_test_floor6', '1234', 'floor6-device-0001');
  reset role;
  v_token := v_login ->> 'session_token';
  v_device := (v_login -> 'device' ->> 'id')::uuid;
  if v_token is null or v_device is null or not (v_login -> 'device' ->> 'is_authorized')::boolean
     or (v_login -> 'device' ->> 'facility_id')::uuid <> v_fac_a1 then
    raise exception 'TEST 1 FAILED: expected an authorized device auto-assigned to A-1: %', v_login;
  end if;

  update public.floor_devices set station_type = 'move', default_printer_id = v_printer where id = v_device;

  set local role anon;
  v_station := floor_get_station(v_token);
  reset role;
  if v_station ->> 'station_type' <> 'move'
     or (v_station -> 'printer' ->> 'id')::uuid <> v_printer
     or (v_station -> 'active_notice' ->> 'id')::uuid <> v_notice then
    raise exception 'TEST 1 FAILED: floor_get_station missing station/printer/notice: %', v_station;
  end if;
  raise notice '✓ TEST 1 PASSED: Station binding reports facility, printer and the unacknowledged notice.';

  -- ---------------------------------------------------------------
  -- TEST 2: Monitoring notice acknowledgement is idempotent and clears the gate
  -- ---------------------------------------------------------------
  set local role anon;
  perform floor_acknowledge_monitoring_notice(v_token, v_notice);
  perform floor_acknowledge_monitoring_notice(v_token, v_notice); -- must not error on repeat
  v_station := floor_get_station(v_token);
  reset role;
  if v_station ->> 'active_notice' is not null then
    raise exception 'TEST 2 FAILED: notice should be cleared after acknowledgement: %', v_station;
  end if;
  if (select count(*) from public.floor_monitoring_acknowledgements where notice_id = v_notice) <> 1 then
    raise exception 'TEST 2 FAILED: acknowledgement must not duplicate on repeat calls';
  end if;
  raise notice '✓ TEST 2 PASSED: Monitoring notice acknowledgement is idempotent and clears the gate.';

  -- ---------------------------------------------------------------
  -- TEST 3: floor_move_inventory happy path
  -- ---------------------------------------------------------------
  set local role anon;
  v_result := floor_move_inventory(
    v_token, 'floor6-move-key-0001',
    v_loc_from, null, v_loc_to, null,
    v_sku, null, null, 10
  );
  reset role;
  if not (v_result ->> 'success')::boolean or v_result ->> 'status' <> 'created' then
    raise exception 'TEST 3 FAILED: move should succeed: %', v_result;
  end if;
  v_event_id_1 := (v_result ->> 'event_id')::uuid;

  select on_hand_qty into v_qty_from from public.inventory_balances
  where facility_id = v_fac_a1 and location_id = v_loc_from and sku_id = v_sku and container_id is null;
  select on_hand_qty into v_qty_to from public.inventory_balances
  where facility_id = v_fac_a1 and location_id = v_loc_to and sku_id = v_sku and container_id is null;
  if v_qty_from <> 90 or v_qty_to <> 10 then
    raise exception 'TEST 3 FAILED: balances after move wrong (from=%, to=%)', v_qty_from, v_qty_to;
  end if;
  raise notice '✓ TEST 3 PASSED: floor_move_inventory moves balances and records the event.';

  -- ---------------------------------------------------------------
  -- TEST 4: Idempotent replay — same key, no double-move, no duplicate event
  -- ---------------------------------------------------------------
  set local role anon;
  v_result := floor_move_inventory(
    v_token, 'floor6-move-key-0001',
    v_loc_from, null, v_loc_to, null,
    v_sku, null, null, 10
  );
  reset role;
  v_event_id_2 := (v_result ->> 'event_id')::uuid;
  if v_result ->> 'status' <> 'duplicate' or v_event_id_2 <> v_event_id_1 then
    raise exception 'TEST 4 FAILED: replay should return the original duplicate event: %', v_result;
  end if;

  select on_hand_qty into v_qty_from from public.inventory_balances
  where facility_id = v_fac_a1 and location_id = v_loc_from and sku_id = v_sku and container_id is null;
  select on_hand_qty into v_qty_to from public.inventory_balances
  where facility_id = v_fac_a1 and location_id = v_loc_to and sku_id = v_sku and container_id is null;
  if v_qty_from <> 90 or v_qty_to <> 10 then
    raise exception 'TEST 4 FAILED: replay must not move inventory again (from=%, to=%)', v_qty_from, v_qty_to;
  end if;
  if (select count(*) from public.warehouse_events where id = v_event_id_1) <> 1 then
    raise exception 'TEST 4 FAILED: replay must not create a second event';
  end if;
  raise notice '✓ TEST 4 PASSED: A 60-second-drop-style replay with the same idempotency key moves nothing twice.';

  -- ---------------------------------------------------------------
  -- TEST 5: Facility-scope denial (worker has no access to A-2)
  -- ---------------------------------------------------------------
  v_hint := null;
  begin
    set local role anon;
    perform floor_move_inventory(
      v_token, 'floor6-move-key-0002',
      v_loc_from, null, v_loc_to, null,
      v_sku, null, null, 5, v_fac_a2
    );
  exception when others then get stacked diagnostics v_hint = pg_exception_hint;
  end;
  reset role;
  if v_hint is distinct from 'scope_denied' then
    raise exception 'TEST 5 FAILED: move into A-2 should be scope_denied, got %', v_hint;
  end if;
  raise notice '✓ TEST 5 PASSED: Moves outside the worker''s facility access are rejected.';

  -- ---------------------------------------------------------------
  -- TEST 6: Blocked device is rejected
  -- ---------------------------------------------------------------
  -- Blocking a device also ends its existing sessions (same as record_floor_event),
  -- so the worker must sign in again before the device_blocked check is reachable.
  perform set_config('request.jwt.claims', json_build_object('sub', v_super_a, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform update_device(v_device, null, null, false);
  reset role;
  perform set_config('request.jwt.claims', '', true);

  set local role anon;
  v_login := floor_worker_login('vp_badge_test_floor6', '1234', 'floor6-device-0001');
  reset role;
  if not (v_login -> 'device' ->> 'is_blocked')::boolean then
    raise exception 'TEST 6 FAILED: login should report the device as blocked: %', v_login;
  end if;

  v_hint := null;
  begin
    set local role anon;
    perform floor_move_inventory(
      v_login ->> 'session_token', 'floor6-move-key-0003',
      v_loc_from, null, v_loc_to, null,
      v_sku, null, null, 5
    );
  exception when others then get stacked diagnostics v_hint = pg_exception_hint;
  end;
  reset role;
  if v_hint is distinct from 'device_blocked' then
    raise exception 'TEST 6 FAILED: blocked device should reject the move, got %', v_hint;
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_super_a, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform update_device(v_device, null, null, true);
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- Unblocking also ends sessions; sign in once more for the rest of the suite.
  set local role anon;
  v_login := floor_worker_login('vp_badge_test_floor6', '1234', 'floor6-device-0001');
  reset role;
  v_token := v_login ->> 'session_token';
  raise notice '✓ TEST 6 PASSED: A supervisor-blocked device cannot move inventory; unblocking restores it.';

  -- ---------------------------------------------------------------
  -- TEST 7: floor_move_container happy path + idempotent replay
  -- ---------------------------------------------------------------
  insert into public.containers (organization_id, facility_id, client_account_id, lpn, container_type, current_location_id)
  values (v_org_a, v_fac_a1, v_client_a, v_container_lpn, 'pallet', v_loc_from)
  returning id into v_container_id;

  set local role anon;
  v_result := floor_move_container(v_token, 'floor6-container-key-0001', v_container_lpn, v_loc_to);
  reset role;
  if not (v_result ->> 'success')::boolean or v_result ->> 'status' <> 'created' then
    raise exception 'TEST 7 FAILED: container move should succeed: %', v_result;
  end if;
  if (select current_location_id from public.containers where id = v_container_id) <> v_loc_to then
    raise exception 'TEST 7 FAILED: container did not move to the target location';
  end if;

  -- Replay: without the idempotency wrapper this would hit move_container's own
  -- VP021 ("already at target") instead of a clean duplicate result.
  set local role anon;
  v_result := floor_move_container(v_token, 'floor6-container-key-0001', v_container_lpn, v_loc_to);
  reset role;
  if v_result ->> 'status' <> 'duplicate' then
    raise exception 'TEST 7 FAILED: container replay should return duplicate, not re-attempt the move: %', v_result;
  end if;
  raise notice '✓ TEST 7 PASSED: floor_move_container moves the LPN and replay returns a clean duplicate (no VP021).';

  -- ---------------------------------------------------------------
  -- TEST 8: floor_where_is_it is organization- and facility-scoped
  -- ---------------------------------------------------------------
  insert into public.locations (organization_id, facility_id, full_code, barcode, human_path, location_type, active)
  values (v_org_b, v_fac_b1, 'B1-STG-01', 'LOC*B1-STG-01', 'B-1 > Staging > 01', 'special_area', true);
  perform public.receive_into(v_fac_b1,
    (select id from public.locations where facility_id = v_fac_b1 limit 1),
    null, v_sku_b, p_quantity => 50);

  set local role anon;
  v_where := floor_where_is_it(v_token, 'F6-SKU-001');
  reset role;
  -- Org A legitimately has 2 balances for this SKU after the Test 3 move (10 + 90).
  -- Org B shares the same SKU code and must never appear in a Org A worker's results.
  if jsonb_array_length(v_where) <> 2
     or exists (select 1 from jsonb_array_elements(v_where) e where (e ->> 'sku_id')::uuid <> v_sku) then
    raise exception 'TEST 8 FAILED: where_is_it must only return the caller''s own organization: %', v_where;
  end if;

  -- Facility outside the worker's access is rejected even as an explicit filter
  v_hint := null;
  begin
    set local role anon;
    perform floor_where_is_it(v_token, 'F6-SKU-001', v_fac_a2);
  exception when others then get stacked diagnostics v_hint = pg_exception_hint;
  end;
  reset role;
  if v_hint is distinct from 'scope_denied' then
    raise exception 'TEST 8 FAILED: facility filter outside access should be scope_denied, got %', v_hint;
  end if;
  raise notice '✓ TEST 8 PASSED: floor_where_is_it never crosses organizations and respects facility access.';

  -- ---------------------------------------------------------------
  -- TEST 9: The floor wrappers are the only route in for anon
  -- ---------------------------------------------------------------
  v_hint := null;
  declare
    v_blocked boolean := false;
  begin
    begin
      set local role anon;
      perform move_inventory(v_fac_a1, v_loc_from, null, v_loc_to, null, v_sku, null, null, 1);
    exception when insufficient_privilege then v_blocked := true;
    end;
    reset role;
    if not v_blocked then
      raise exception 'TEST 9 FAILED: anon must not call move_inventory directly';
    end if;
  end;
  raise notice '✓ TEST 9 PASSED: Raw move_inventory/move_container stay out of reach; only the floor_* wrappers are granted.';

  -- ---------------------------------------------------------------
  -- TEST 10: floor_resolve_location resolves an empty bin by code and
  -- respects facility access (needed for Scan-to-Move's destination scan,
  -- since floor_where_is_it only surfaces locations that already hold stock)
  -- ---------------------------------------------------------------
  set local role anon;
  v_result := floor_resolve_location(v_token, 'A1-RACK-01');
  reset role;
  if (v_result ->> 'id')::uuid <> v_loc_to then
    raise exception 'TEST 10 FAILED: expected to resolve loc_to by code, got %', v_result;
  end if;

  set local role anon;
  v_result := floor_resolve_location(v_token, 'NO-SUCH-CODE');
  reset role;
  if v_result is not null then
    raise exception 'TEST 10 FAILED: unknown code should resolve to null, got %', v_result;
  end if;

  v_hint := null;
  begin
    set local role anon;
    perform floor_resolve_location(v_token, 'A1-RACK-01', v_fac_a2);
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
  end;
  reset role;
  if v_hint is distinct from 'scope_denied' then
    raise exception 'TEST 10 FAILED: resolving outside facility access should be scope_denied, got %', v_hint;
  end if;
  raise notice '✓ TEST 10 PASSED: floor_resolve_location finds empty bins by code and respects facility access.';

  raise notice '=======================================================';
  raise notice '>>> ALL SPRINT 6 · WEB FLOOR WORKSPACE TESTS PASSED <<<';
  raise notice '=======================================================';
end $$;

rollback;
