-- ====================================================================
-- VentoryPoint Phase 1 Sprint 7: Inbound Receiving & Putaway Test Suite
-- ====================================================================
-- Validates (Sprint 7 PRD §3.2-3.4, §4 Acceptance Criteria):
--  1. floor_open_receipt against an ASN creates a receipt and flips the ASN
--     to 'receiving'
--  2. floor_receive_line converts a case UOM to eaches (10 cases of a
--     12-each SKU adds 120 eaches) and flags an over-receipt exception
--     past the 5% tolerance
--  3. floor_receive_line idempotent replay — no double balance, same event
--  4. floor_receive_line requires N distinct serial scans for a serialized
--     SKU and rejects a serial already active elsewhere as a duplicate
--  5. close_receipt is blocked while an exception line is unresolved, and
--     succeeds with a correct over/short summary once approved
--  6. floor_putaway_suggest prefers an empty matching bin, then prefers a
--     bin already holding the same SKU on a later task
--  7. floor_putaway_complete moves inventory, marks the task complete, and
--     is idempotent on replay
--  8. Facility-scope denial for a worker without access
--
-- Runs inside a transaction that is rolled back.
-- ====================================================================

begin;

do $$
declare
  v_org uuid := gen_random_uuid();
  v_owner uuid := gen_random_uuid();
  v_super uuid := gen_random_uuid();
  v_worker uuid := gen_random_uuid();
  v_fac_a uuid;
  v_fac_b uuid;
  v_client uuid;
  v_worker_member uuid;
  v_super_member uuid;
  v_loc_dock uuid;
  v_loc_bin1 uuid;
  v_loc_bin2 uuid;
  v_sku_case uuid;
  v_sku_serial uuid;
  v_asn uuid;
  v_asn_line uuid;
  v_login jsonb;
  v_token text;
  v_device uuid;
  v_result jsonb;
  v_sqlstate text;
  v_receipt_id uuid;
  v_receipt_line_id uuid;
  v_putaway_id_1 uuid;
  v_putaway_id_2 uuid;
  v_event_id_1 uuid;
  v_event_id_2 uuid;
  v_qty numeric;
  v_status text;
  v_suggested uuid;
  v_receipt_id_2 uuid;
begin
  raise notice '>>> STARTING SPRINT 7 · INBOUND RECEIVING & PUTAWAY TEST SUITE <<<';

  -- ---------------------------------------------------------------
  -- Fixtures
  -- ---------------------------------------------------------------
  insert into public.profiles (id, email, first_name, last_name) values
    (v_owner, 'owner@floor7.test', 'Olivia', 'Owner'),
    (v_super, 'super@floor7.test', 'Sam', 'Super'),
    (v_worker, null, 'Wes', 'Worker');

  insert into public.organizations (id, name) values (v_org, 'Floor7 Org');

  insert into public.facilities (organization_id, name, short_code) values (v_org, 'Facility A', 'FACA') returning id into v_fac_a;
  insert into public.facilities (organization_id, name, short_code) values (v_org, 'Facility B', 'FACB') returning id into v_fac_b;

  insert into public.organization_members (organization_id, user_id, role, is_active, all_facilities)
    values (v_org, v_owner, 'owner', true, true);
  insert into public.organization_members (organization_id, user_id, role, is_active, all_facilities)
    values (v_org, v_super, 'supervisor', true, true) returning id into v_super_member;
  insert into public.organization_members (organization_id, user_id, role, is_active, all_facilities)
    values (v_org, v_worker, 'floor_worker', true, false) returning id into v_worker_member;
  insert into public.member_facility_access (member_id, facility_id) values (v_worker_member, v_fac_a);

  insert into public.floor_worker_credentials (organization_id, member_id, worker_code, badge_token, pin_hash)
  values (v_org, v_worker_member, 'W-701', 'vp_badge_test_floor7', hash_worker_pin('1234'));

  insert into public.client_accounts (organization_id, name, short_code, status)
  values (v_org, 'Floor7 Client', 'F7A', 'active') returning id into v_client;

  insert into public.locations (organization_id, facility_id, full_code, barcode, human_path, location_type, active, receivable)
  values (v_org, v_fac_a, 'A-DOCK-01', 'LOC*A-DOCK-01', 'A > Dock > 01', 'special_area', true, true)
  returning id into v_loc_dock;
  insert into public.locations (organization_id, facility_id, full_code, barcode, human_path, location_type, active, receivable)
  values (v_org, v_fac_a, 'A-RACK-01', 'LOC*A-RACK-01', 'A > Rack > 01', 'rack_pallet_position', true, true)
  returning id into v_loc_bin1;
  insert into public.locations (organization_id, facility_id, full_code, barcode, human_path, location_type, active, receivable)
  values (v_org, v_fac_a, 'A-RACK-02', 'LOC*A-RACK-02', 'A > Rack > 02', 'rack_pallet_position', true, true)
  returning id into v_loc_bin2;

  insert into public.skus (organization_id, client_account_id, code, name, tracking_class, rotation_rule)
  values (v_org, v_client, 'F7-CASE-001', 'Floor7 Cased Widget', 'non_unique', 'fifo')
  returning id into v_sku_case;
  insert into public.sku_uoms (organization_id, sku_id, uom_level, uom_name, conversion_factor)
  values (v_org, v_sku_case, 'case', 'Case of 12', 12);

  insert into public.skus (organization_id, client_account_id, code, name, tracking_class, rotation_rule, serial_source, serial_capture_point)
  values (v_org, v_client, 'F7-SERIAL-001', 'Floor7 Serialized Widget', 'serial', 'fifo', 'manufacturer', 'receipt')
  returning id into v_sku_serial;

  insert into public.asns (organization_id, facility_id, client_account_id, reference_number, status)
  values (v_org, v_fac_a, v_client, 'ASN-0001', 'expected') returning id into v_asn;
  insert into public.asn_lines (asn_id, sku_id, expected_qty, uom_level)
  values (v_asn, v_sku_case, 100, 'each') returning id into v_asn_line;

  set local role anon;
  v_login := floor_worker_login('vp_badge_test_floor7', '1234', 'floor7-device-0001');
  reset role;
  v_token := v_login ->> 'session_token';
  v_device := (v_login -> 'device' ->> 'id')::uuid;
  if v_token is null or (v_login -> 'device' ->> 'facility_id')::uuid <> v_fac_a then
    raise exception 'FIXTURE FAILED: expected an authorized device auto-assigned to Facility A: %', v_login;
  end if;

  -- ---------------------------------------------------------------
  -- TEST 1: floor_open_receipt against an ASN
  -- ---------------------------------------------------------------
  set local role anon;
  v_result := floor_open_receipt(v_token, v_fac_a, v_asn);
  reset role;
  if not (v_result ->> 'success')::boolean or v_result ->> 'asn_id' is null then
    raise exception 'TEST 1 FAILED: expected a receipt opened against the ASN: %', v_result;
  end if;
  v_receipt_id := (v_result ->> 'receipt_id')::uuid;
  if (select status from public.asns where id = v_asn) <> 'receiving' then
    raise exception 'TEST 1 FAILED: ASN should flip to receiving';
  end if;
  raise notice '✓ TEST 1 PASSED: floor_open_receipt opens a receipt against the ASN and flips it to receiving.';

  -- ---------------------------------------------------------------
  -- TEST 1b: floor_resolve_sku finds a SKU by code for a worker who has
  -- never scanned it before (resolve_barcode is authenticated-only and
  -- floor_where_is_it can't find a SKU with zero stock yet).
  -- ---------------------------------------------------------------
  set local role anon;
  v_result := floor_resolve_sku(v_token, 'F7-CASE-001');
  reset role;
  if (v_result ->> 'sku_id')::uuid <> v_sku_case then
    raise exception 'TEST 1b FAILED: expected to resolve the SKU by code: %', v_result;
  end if;
  raise notice '✓ TEST 1b PASSED: floor_resolve_sku resolves a never-before-scanned SKU by code.';

  -- ---------------------------------------------------------------
  -- TEST 2: Case-to-each conversion + over-receipt tolerance exception
  -- 10 cases of a 12-each SKU must add 120 eaches; 120 > 100*1.05 trips
  -- the over-receipt tolerance and flags the line as an exception.
  -- ---------------------------------------------------------------
  set local role anon;
  v_result := floor_receive_line(
    v_token, 'floor7-recv-key-0001', v_receipt_id, v_sku_case, v_loc_dock,
    10, 'case'
  );
  reset role;
  if not (v_result ->> 'success')::boolean or (v_result ->> 'quantity_received_each')::numeric <> 120 then
    raise exception 'TEST 2 FAILED: expected 120 eaches received: %', v_result;
  end if;
  v_receipt_line_id := (v_result ->> 'receipt_line_id')::uuid;
  v_putaway_id_1 := (v_result ->> 'putaway_task_id')::uuid;
  v_event_id_1 := (v_result ->> 'event_id')::uuid;

  select on_hand_qty into v_qty from public.inventory_balances
  where facility_id = v_fac_a and location_id = v_loc_dock and sku_id = v_sku_case and container_id is null;
  if v_qty <> 120 then
    raise exception 'TEST 2 FAILED: dock balance should be 120, got %', v_qty;
  end if;

  select status into v_status from public.receipt_lines where id = v_receipt_line_id;
  if v_status <> 'exception' then
    raise exception 'TEST 2 FAILED: over-receipt should flag the line as an exception, got %', v_status;
  end if;
  raise notice '✓ TEST 2 PASSED: 10 cases of a 12-each SKU adds 120 eaches, and the 5%% over-receipt tolerance flags an exception.';

  -- ---------------------------------------------------------------
  -- TEST 3: Idempotent replay — same key, no double receipt
  -- ---------------------------------------------------------------
  set local role anon;
  v_result := floor_receive_line(
    v_token, 'floor7-recv-key-0001', v_receipt_id, v_sku_case, v_loc_dock,
    10, 'case'
  );
  reset role;
  v_event_id_2 := (v_result ->> 'event_id')::uuid;
  if v_result ->> 'status' <> 'duplicate' or v_event_id_2 <> v_event_id_1 then
    raise exception 'TEST 3 FAILED: replay should return the original duplicate event: %', v_result;
  end if;
  select on_hand_qty into v_qty from public.inventory_balances
  where facility_id = v_fac_a and location_id = v_loc_dock and sku_id = v_sku_case and container_id is null;
  if v_qty <> 120 then
    raise exception 'TEST 3 FAILED: replay must not receive the quantity twice (balance=%)', v_qty;
  end if;
  if (select count(*) from public.putaway_tasks where receipt_line_id = v_receipt_line_id) <> 1 then
    raise exception 'TEST 3 FAILED: replay must not create a second putaway task';
  end if;
  raise notice '✓ TEST 3 PASSED: floor_receive_line replay with the same idempotency key receives nothing twice.';

  -- ---------------------------------------------------------------
  -- TEST 4: Serialized receiving — distinct serials required, and a
  -- serial already active elsewhere is rejected as a duplicate.
  -- ---------------------------------------------------------------
  set local role anon;
  v_result := floor_open_receipt(v_token, v_fac_a);
  reset role;
  v_receipt_id_2 := (v_result ->> 'receipt_id')::uuid;

  set local role anon;
  v_result := floor_receive_line(
    v_token, 'floor7-recv-key-0002', v_receipt_id_2, v_sku_serial, v_loc_dock,
    3, 'each', null, null, null, array['SN-001', 'SN-002', 'SN-003']
  );
  reset role;
  if (select count(*) from public.serials where sku_id = v_sku_serial) <> 3 then
    raise exception 'TEST 4 FAILED: expected 3 distinct serials inserted: %', v_result;
  end if;

  declare
    v_hint text;
  begin
    v_hint := null;
    begin
      set local role anon;
      perform floor_receive_line(
        v_token, 'floor7-recv-key-0004', v_receipt_id_2, v_sku_serial, v_loc_dock,
        1, 'each', null, null, null, array['SN-002']
      );
    exception when others then get stacked diagnostics v_hint = pg_exception_hint;
    end;
    reset role;
    if v_hint is distinct from 'duplicate_serial' then
      raise exception 'TEST 4 FAILED: re-receiving an active serial should be duplicate_serial, got %', v_hint;
    end if;
  end;
  raise notice '✓ TEST 4 PASSED: a serial already in stock anywhere is rejected as a duplicate.';

  -- ---------------------------------------------------------------
  -- TEST 5: close_receipt blocked by an unresolved exception, then
  -- succeeds once approved, with a correct over/short summary.
  -- ---------------------------------------------------------------
  v_sqlstate := null;
  begin
    perform close_receipt(v_receipt_id, v_super_member, 'supervisor');
  exception when others then v_sqlstate := sqlstate;
  end;
  if v_sqlstate is distinct from 'VP073' then
    raise exception 'TEST 5 FAILED: closing with an open exception should fail VP073, got %', v_sqlstate;
  end if;

  perform approve_receipt_exception(v_receipt_line_id, v_super_member, 'supervisor', 'accepted overage');
  if (select status from public.receipt_lines where id = v_receipt_line_id) <> 'closed' then
    raise exception 'TEST 5 FAILED: approved exception line should be closed';
  end if;

  v_result := close_receipt(v_receipt_id, v_super_member, 'supervisor');
  if not (v_result ->> 'success')::boolean
     or (v_result ->> 'over_qty')::numeric <> 20
     or (v_result ->> 'short_qty')::numeric <> 0 then
    raise exception 'TEST 5 FAILED: expected over_qty=20, short_qty=0: %', v_result;
  end if;
  if (select status from public.receipts where id = v_receipt_id) <> 'closed' then
    raise exception 'TEST 5 FAILED: receipt should be closed';
  end if;
  raise notice '✓ TEST 5 PASSED: close_receipt blocks on an unresolved exception, then closes with the correct over/short summary.';

  -- ---------------------------------------------------------------
  -- TEST 6/7: floor_putaway_suggest prefers an empty matching bin, then
  -- a bin already holding the SKU on a later task; floor_putaway_complete
  -- moves inventory, marks the task complete, and replays idempotently.
  -- ---------------------------------------------------------------
  set local role anon;
  v_result := floor_putaway_suggest(v_token, v_putaway_id_1);
  reset role;
  v_suggested := (v_result ->> 'suggested_location_id')::uuid;
  if v_suggested is distinct from v_loc_bin1 and v_suggested is distinct from v_loc_bin2 then
    raise exception 'TEST 6 FAILED: expected an empty bin suggestion, got %', v_result;
  end if;

  set local role anon;
  v_result := floor_putaway_complete(v_token, 'floor7-putaway-key-0001', v_putaway_id_1, v_suggested);
  reset role;
  if not (v_result ->> 'success')::boolean or v_result ->> 'status' <> 'created' then
    raise exception 'TEST 7 FAILED: putaway should succeed: %', v_result;
  end if;
  if (select status from public.putaway_tasks where id = v_putaway_id_1) <> 'completed' then
    raise exception 'TEST 7 FAILED: task should be marked completed';
  end if;
  select on_hand_qty into v_qty from public.inventory_balances
  where facility_id = v_fac_a and location_id = v_suggested and sku_id = v_sku_case and container_id is null;
  if v_qty <> 120 then
    raise exception 'TEST 7 FAILED: putaway should move the full 120 into the suggested bin, got %', v_qty;
  end if;

  -- Idempotent replay of the completed putaway.
  set local role anon;
  v_result := floor_putaway_complete(v_token, 'floor7-putaway-key-0001', v_putaway_id_1, v_suggested);
  reset role;
  if v_result ->> 'status' <> 'duplicate' then
    raise exception 'TEST 7 FAILED: replay should return duplicate, not re-attempt the move: %', v_result;
  end if;
  raise notice '✓ TEST 7 PASSED: floor_putaway_complete moves inventory, marks the task complete, and replays idempotently.';

  -- A second batch of the same SKU should now be suggested back into the
  -- bin that already holds it, ahead of the remaining empty bin.
  set local role anon;
  v_result := floor_receive_line(
    v_token, 'floor7-recv-key-0005', v_receipt_id_2, v_sku_case, v_loc_dock,
    5, 'each'
  );
  reset role;
  v_putaway_id_2 := (v_result ->> 'putaway_task_id')::uuid;

  set local role anon;
  v_result := floor_putaway_suggest(v_token, v_putaway_id_2);
  reset role;
  if (v_result ->> 'suggested_location_id')::uuid <> v_suggested then
    raise exception 'TEST 6 FAILED: a second batch of the same SKU should be suggested into the bin that already holds it: %', v_result;
  end if;
  raise notice '✓ TEST 6 PASSED: floor_putaway_suggest prefers an empty matching bin first, then a bin already holding the same SKU.';

  -- ---------------------------------------------------------------
  -- TEST 8: Facility-scope denial for a worker without access to Facility B
  -- ---------------------------------------------------------------
  declare
    v_hint text;
  begin
    v_hint := null;
    begin
      set local role anon;
      perform floor_open_receipt(v_token, v_fac_b);
    exception when others then get stacked diagnostics v_hint = pg_exception_hint;
    end;
    reset role;
    if v_hint is distinct from 'scope_denied' then
      raise exception 'TEST 8 FAILED: opening a receipt in Facility B should be scope_denied, got %', v_hint;
    end if;
  end;
  raise notice '✓ TEST 8 PASSED: Facility-scope access is enforced on the new floor RPCs.';

  raise notice '=======================================================';
  raise notice '>>> ALL SPRINT 7 · INBOUND RECEIVING & PUTAWAY TESTS PASSED <<<';
  raise notice '=======================================================';
end $$;

rollback;
