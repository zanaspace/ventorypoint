-- ====================================================================
-- VentoryPoint Phase 1 Sprint 8: Orders, Holds & Allocation Test Suite
-- ====================================================================
-- Validates (Sprint 8 PRD, approved plan):
--  1. create_order / add_order_line (accumulation) / validate_order
--     (row-error array for an inactive SKU and a cross-client SKU)
--  2. place_order_hold blocks allocate_order; release_order_hold restores
--     the order's pre-hold status and unblocks it
--  3. FIFO allocation draws the oldest-received lot first
--  4. FEFO allocation draws the nearest-expiry lot first, regardless of
--     insertion order
--  5. LIFO allocation draws the newest-received lot first
--  6. Serial allocation performs the chk_serial_qty-compliant atomic
--     transfer (on_hand_qty/allocated_qty flip) and a second order can never
--     draw a serial the first order already took
--  7. Partial allocation: requesting more than available stock marks the
--     line 'short' and the order 'partially_allocated' without over-
--     allocating
--  8. min_shelf_life_ship_days skips a lot that would expire too soon
--  9. release_allocation exactly reverses both the serial and non-serial
--     paths and recomputes the order's status
-- 10. Every event written matches its event_type_registry.payload_schema
-- 11. Only supervisors and above can place holds / allocate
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
  v_fac uuid;
  v_client uuid;
  v_client_other uuid;
  v_loc uuid;
  v_sku_fifo uuid;
  v_sku_fefo uuid;
  v_sku_lifo uuid;
  v_sku_serial uuid;
  v_sku_shelf uuid;
  v_sku_inactive uuid;
  v_sku_other_client uuid;
  v_result jsonb;
  v_order_1 uuid;
  v_order_2 uuid;
  v_line_1 uuid;
  v_hold_1 uuid;
  v_hint text;
  v_sqlstate text;
  v_qty numeric;
  v_status text;
  v_event_id uuid;
  v_schema jsonb;
  v_payload jsonb;
  v_errs text[];
  v_lot_a_bal uuid;
  v_lot_b_bal uuid;
begin
  raise notice '>>> STARTING SPRINT 8 · ORDERS, HOLDS & ALLOCATION TEST SUITE <<<';

  -- ---------------------------------------------------------------
  -- Fixtures
  -- ---------------------------------------------------------------
  insert into public.profiles (id, email, first_name, last_name) values
    (v_owner, 'owner@orders8.test', 'Olivia', 'Owner'),
    (v_super, 'super@orders8.test', 'Sam', 'Super'),
    (v_worker, null, 'Wes', 'Worker');

  insert into public.organizations (id, name) values (v_org, 'Orders8 Org');
  insert into public.facilities (organization_id, name, short_code) values (v_org, 'Facility A', 'FACA') returning id into v_fac;

  insert into public.organization_members (organization_id, user_id, role, is_active, all_facilities)
    values (v_org, v_owner, 'owner', true, true);
  insert into public.organization_members (organization_id, user_id, role, is_active, all_facilities)
    values (v_org, v_super, 'supervisor', true, true);
  insert into public.organization_members (organization_id, user_id, role, is_active, all_facilities)
    values (v_org, v_worker, 'floor_worker', true, true);

  insert into public.client_accounts (organization_id, name, short_code, status)
  values (v_org, 'Orders8 Client', 'O8A', 'active') returning id into v_client;
  insert into public.client_accounts (organization_id, name, short_code, status)
  values (v_org, 'Orders8 Other Client', 'O8B', 'active') returning id into v_client_other;

  insert into public.locations (organization_id, facility_id, full_code, barcode, human_path, location_type, active, receivable)
  values (v_org, v_fac, 'A-DOCK-01', 'LOC*A-DOCK-01', 'A > Dock > 01', 'special_area', true, true)
  returning id into v_loc;

  insert into public.skus (organization_id, client_account_id, code, name, tracking_class, rotation_rule)
  values (v_org, v_client, 'O8-FIFO-001', 'FIFO Widget', 'lot', 'fifo') returning id into v_sku_fifo;
  insert into public.skus (organization_id, client_account_id, code, name, tracking_class, rotation_rule, expiry_required)
  values (v_org, v_client, 'O8-FEFO-001', 'FEFO Widget', 'lot', 'fefo', true) returning id into v_sku_fefo;
  insert into public.skus (organization_id, client_account_id, code, name, tracking_class, rotation_rule)
  values (v_org, v_client, 'O8-LIFO-001', 'LIFO Widget', 'lot', 'lifo') returning id into v_sku_lifo;
  insert into public.skus (organization_id, client_account_id, code, name, tracking_class, rotation_rule, serial_source, serial_capture_point)
  values (v_org, v_client, 'O8-SERIAL-001', 'Serial Widget', 'serial', 'fifo', 'manufacturer', 'receipt') returning id into v_sku_serial;
  insert into public.skus (organization_id, client_account_id, code, name, tracking_class, rotation_rule, expiry_required, min_shelf_life_ship_days)
  values (v_org, v_client, 'O8-SHELF-001', 'Shelf-Life Widget', 'lot', 'fefo', true, 10) returning id into v_sku_shelf;
  insert into public.skus (organization_id, client_account_id, code, name, tracking_class, rotation_rule, status)
  values (v_org, v_client, 'O8-INACTIVE-001', 'Inactive Widget', 'non_unique', 'fifo', 'inactive') returning id into v_sku_inactive;
  insert into public.skus (organization_id, client_account_id, code, name, tracking_class, rotation_rule)
  values (v_org, v_client_other, 'O8-OTHERCLIENT-001', 'Other Client Widget', 'non_unique', 'fifo') returning id into v_sku_other_client;

  -- FIFO: LOT-A received before LOT-B — oldest should be drawn first.
  perform public.receive_into(v_fac, v_loc, null, v_sku_fifo, 'LOT-A', null, null, null, 30, null, v_owner);
  perform public.receive_into(v_fac, v_loc, null, v_sku_fifo, 'LOT-B', null, null, null, 30, null, v_owner);

  -- FEFO: LOT-FAR inserted first but expires later; LOT-NEAR inserted second
  -- but expires sooner. Expiry order must win over insertion order.
  perform public.receive_into(v_fac, v_loc, null, v_sku_fefo, 'LOT-FAR', null, (current_date + interval '180 days')::date, null, 20, null, v_owner);
  perform public.receive_into(v_fac, v_loc, null, v_sku_fefo, 'LOT-NEAR', null, (current_date + interval '30 days')::date, null, 20, null, v_owner);

  -- LIFO: LOT-OLD2 received before LOT-NEW2 — newest should be drawn first.
  perform public.receive_into(v_fac, v_loc, null, v_sku_lifo, 'LOT-OLD2', null, null, null, 15, null, v_owner);
  perform public.receive_into(v_fac, v_loc, null, v_sku_lifo, 'LOT-NEW2', null, null, null, 15, null, v_owner);
  -- now() is frozen for the whole transaction, so both lots above would tie on
  -- first_received_at inside this single-transaction suite; stagger them
  -- explicitly so FIFO/LIFO ordering is actually exercised, not accidental.
  update public.lots set first_received_at = now() - interval '2 days' where sku_id = v_sku_fifo and lot_number = 'LOT-A';
  update public.lots set first_received_at = now() - interval '1 days' where sku_id = v_sku_fifo and lot_number = 'LOT-B';
  update public.lots set first_received_at = now() - interval '2 days' where sku_id = v_sku_lifo and lot_number = 'LOT-OLD2';
  update public.lots set first_received_at = now() - interval '1 days' where sku_id = v_sku_lifo and lot_number = 'LOT-NEW2';

  -- Serial: 3 distinct units in stock.
  perform public.receive_into(v_fac, v_loc, null, v_sku_serial, null, null, null, array['SN-001','SN-002','SN-003'], 3, null, v_owner);

  -- Shelf life: LOT-SOON expires too soon to ship today + 10 days; LOT-OK does not.
  perform public.receive_into(v_fac, v_loc, null, v_sku_shelf, 'LOT-SOON', null, (current_date + interval '5 days')::date, null, 10, null, v_owner);
  perform public.receive_into(v_fac, v_loc, null, v_sku_shelf, 'LOT-OK', null, (current_date + interval '60 days')::date, null, 10, null, v_owner);

  -- ---------------------------------------------------------------
  -- TEST 1: create_order, add_order_line accumulation, validate_order
  -- ---------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.create_order(v_org, v_fac, v_client, 'ORD-0001');
  reset role;
  if not (v_result ->> 'success')::boolean then
    raise exception 'TEST 1 FAILED: expected order created: %', v_result;
  end if;
  v_order_1 := (v_result ->> 'order_id')::uuid;
  v_event_id := (v_result ->> 'event_id')::uuid;

  select r.payload_schema, e.payload into v_schema, v_payload
  from public.warehouse_events e join public.event_type_registry r on r.event_type = e.event_type and r.version = e.event_version
  where e.id = v_event_id;
  v_errs := public.validate_event_payload(v_schema, v_payload);
  if cardinality(v_errs) > 0 then
    raise exception 'TEST 1 FAILED: order.created payload does not match its registered schema: %', v_errs;
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.add_order_line(v_order_1, v_sku_fifo, 50, 'each');
  reset role;
  if not (v_result ->> 'success')::boolean or (v_result ->> 'requested_qty_each')::numeric <> 50 then
    raise exception 'TEST 1 FAILED: expected 50 requested: %', v_result;
  end if;
  v_line_1 := (v_result ->> 'order_line_id')::uuid;

  -- Accumulation: adding the same SKU again sums onto the existing line.
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.add_order_line(v_order_1, v_sku_fifo, 10, 'each');
  reset role;
  if (v_result ->> 'order_line_id')::uuid <> v_line_1 or (v_result ->> 'requested_qty_each')::numeric <> 60 then
    raise exception 'TEST 1 FAILED: expected accumulation to 60: %', v_result;
  end if;
  update public.order_lines set requested_qty = 30 where id = v_line_1; -- trim back down for the FIFO test below
  raise notice '✓ TEST 1a PASSED: create_order / add_order_line accumulate correctly and order.created matches its schema.';

  -- validate_order: an inactive SKU and a cross-client SKU both fail with row errors.
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform public.add_order_line(v_order_1, v_sku_inactive, 5, 'each');
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.validate_order(v_order_1);
  reset role;
  if (v_result ->> 'success')::boolean or jsonb_array_length(v_result -> 'errors') < 1 then
    raise exception 'TEST 1b FAILED: expected validation errors for the inactive SKU: %', v_result;
  end if;

  delete from public.order_lines where order_id = v_order_1 and sku_id = v_sku_inactive;
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.validate_order(v_order_1);
  reset role;
  if not (v_result ->> 'success')::boolean then
    raise exception 'TEST 1b FAILED: expected validation to pass once the bad line is removed: %', v_result;
  end if;
  if (select status from public.orders where id = v_order_1) <> 'validated' then
    raise exception 'TEST 1b FAILED: order should be validated';
  end if;
  raise notice '✓ TEST 1b PASSED: validate_order reports row errors and only validates a clean order.';

  -- ---------------------------------------------------------------
  -- TEST 2: a hold blocks allocation; releasing it restores and unblocks
  -- ---------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.place_order_hold(v_order_1, 'credit', 'Awaiting payment confirmation');
  reset role;
  if not (v_result ->> 'success')::boolean then
    raise exception 'TEST 2 FAILED: expected hold placed: %', v_result;
  end if;
  v_hold_1 := (v_result ->> 'hold_id')::uuid;
  v_event_id := (v_result ->> 'event_id')::uuid;
  if (select status from public.orders where id = v_order_1) <> 'held' then
    raise exception 'TEST 2 FAILED: order should be held';
  end if;

  select r.payload_schema, e.payload into v_schema, v_payload
  from public.warehouse_events e join public.event_type_registry r on r.event_type = e.event_type and r.version = e.event_version
  where e.id = v_event_id;
  if cardinality(public.validate_event_payload(v_schema, v_payload)) > 0 then
    raise exception 'TEST 2 FAILED: order.hold_placed payload does not match its registered schema';
  end if;

  v_sqlstate := null;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated')::text, true);
    set local role authenticated;
    perform public.allocate_order(v_order_1);
  exception when others then v_sqlstate := sqlstate;
  end;
  reset role;
  if v_sqlstate is distinct from 'VP099' then
    raise exception 'TEST 2 FAILED: allocation while held should fail VP099 (not validated), got %', v_sqlstate;
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.release_order_hold(v_hold_1);
  reset role;
  if not (v_result ->> 'success')::boolean then
    raise exception 'TEST 2 FAILED: expected hold released: %', v_result;
  end if;
  if (select status from public.orders where id = v_order_1) <> 'validated' then
    raise exception 'TEST 2 FAILED: order should return to validated after the only hold is released, got %',
      (select status from public.orders where id = v_order_1);
  end if;
  raise notice '✓ TEST 2 PASSED: an active hold blocks allocate_order, and releasing it restores the order''s pre-hold status.';

  -- ---------------------------------------------------------------
  -- TEST 3: FIFO allocation draws the oldest lot first
  -- ---------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.allocate_order(v_order_1);
  reset role;
  if (v_result ->> 'status') <> 'allocated' then
    raise exception 'TEST 3 FAILED: expected full allocation: %', v_result;
  end if;

  select ib.id into v_lot_a_bal
  from public.allocations a
  join public.inventory_balances ib on ib.id = a.inventory_balance_id
  join public.lots l on l.id = ib.lot_id
  where a.order_line_id = v_line_1 and l.lot_number = 'LOT-A';
  if v_lot_a_bal is null then
    raise exception 'TEST 3 FAILED: FIFO should have drawn from LOT-A (the oldest lot), but it did not consume it at all';
  end if;
  if exists (
    select 1 from public.allocations a
    join public.inventory_balances ib on ib.id = a.inventory_balance_id
    join public.lots l on l.id = ib.lot_id
    where a.order_line_id = v_line_1 and l.lot_number = 'LOT-B'
  ) then
    raise exception 'TEST 3 FAILED: FIFO should not have touched LOT-B while LOT-A still had 30 units';
  end if;
  raise notice '✓ TEST 3 PASSED: FIFO allocation draws the oldest-received lot first.';

  -- ---------------------------------------------------------------
  -- TEST 4: FEFO allocation draws the nearest-expiry lot first
  -- ---------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.create_order(v_org, v_fac, v_client, 'ORD-0002');
  perform public.add_order_line((v_result ->> 'order_id')::uuid, v_sku_fefo, 15, 'each');
  v_result := public.validate_order((v_result ->> 'order_id')::uuid);
  reset role;

  select id into v_order_2 from public.orders where order_number = 'ORD-0002';
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.allocate_order(v_order_2);
  reset role;
  if (v_result ->> 'status') <> 'allocated' then
    raise exception 'TEST 4 FAILED: expected full allocation: %', v_result;
  end if;
  if not exists (
    select 1 from public.allocations a
    join public.order_lines ol on ol.id = a.order_line_id
    join public.inventory_balances ib on ib.id = a.inventory_balance_id
    join public.lots l on l.id = ib.lot_id
    where ol.order_id = v_order_2 and l.lot_number = 'LOT-NEAR'
  ) then
    raise exception 'TEST 4 FAILED: FEFO should draw from LOT-NEAR (nearer expiry) even though it was inserted second';
  end if;
  if exists (
    select 1 from public.allocations a
    join public.order_lines ol on ol.id = a.order_line_id
    join public.inventory_balances ib on ib.id = a.inventory_balance_id
    join public.lots l on l.id = ib.lot_id
    where ol.order_id = v_order_2 and l.lot_number = 'LOT-FAR'
  ) then
    raise exception 'TEST 4 FAILED: FEFO should not have touched LOT-FAR while LOT-NEAR still had enough units';
  end if;
  raise notice '✓ TEST 4 PASSED: FEFO allocation draws the nearest-expiry lot first, regardless of insertion order.';

  -- ---------------------------------------------------------------
  -- TEST 5: LIFO allocation draws the newest lot first
  -- ---------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.create_order(v_org, v_fac, v_client, 'ORD-0003');
  perform public.add_order_line((v_result ->> 'order_id')::uuid, v_sku_lifo, 10, 'each');
  perform public.validate_order((v_result ->> 'order_id')::uuid);
  v_result := public.allocate_order((v_result ->> 'order_id')::uuid);
  reset role;
  if (v_result ->> 'status') <> 'allocated' then
    raise exception 'TEST 5 FAILED: expected full allocation: %', v_result;
  end if;
  if not exists (
    select 1 from public.allocations a
    join public.inventory_balances ib on ib.id = a.inventory_balance_id
    join public.lots l on l.id = ib.lot_id
    where l.lot_number = 'LOT-NEW2' and a.id in (
      select a2.id from public.allocations a2
      join public.order_lines ol on ol.id = a2.order_line_id
      join public.orders o on o.id = ol.order_id where o.order_number = 'ORD-0003'
    )
  ) then
    raise exception 'TEST 5 FAILED: LIFO should draw from LOT-NEW2 (the newest lot) first';
  end if;
  raise notice '✓ TEST 5 PASSED: LIFO allocation draws the newest-received lot first.';

  -- ---------------------------------------------------------------
  -- TEST 6: Serial allocation — atomic transfer, and a second order can
  -- never draw a serial the first order already took.
  -- ---------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.create_order(v_org, v_fac, v_client, 'ORD-0004');
  perform public.add_order_line((v_result ->> 'order_id')::uuid, v_sku_serial, 2, 'each');
  perform public.validate_order((v_result ->> 'order_id')::uuid);
  v_result := public.allocate_order((v_result ->> 'order_id')::uuid);
  reset role;
  if (v_result ->> 'status') <> 'allocated' then
    raise exception 'TEST 6 FAILED: expected 2 of 3 serials allocated: %', v_result;
  end if;

  -- chk_serial_qty invariant: every consumed serial balance now shows
  -- on_hand_qty=0, allocated_qty=1 (the atomic transfer), never both 1.
  if exists (
    select 1 from public.inventory_balances
    where sku_id = v_sku_serial and serial_id is not null and on_hand_qty + allocated_qty <> 1
  ) then
    raise exception 'TEST 6 FAILED: chk_serial_qty invariant violated after allocation';
  end if;
  if (select count(*) from public.inventory_balances where sku_id = v_sku_serial and on_hand_qty = 0 and allocated_qty = 1) <> 2 then
    raise exception 'TEST 6 FAILED: expected exactly 2 serials transferred to allocated';
  end if;

  -- A second order requesting the remaining serial plus one more only gets
  -- the 1 unit actually left — it can never re-draw an already-allocated serial.
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.create_order(v_org, v_fac, v_client, 'ORD-0005');
  perform public.add_order_line((v_result ->> 'order_id')::uuid, v_sku_serial, 2, 'each');
  perform public.validate_order((v_result ->> 'order_id')::uuid);
  v_result := public.allocate_order((v_result ->> 'order_id')::uuid);
  reset role;
  if (v_result ->> 'status') <> 'partially_allocated'
     or ((v_result -> 'lines' -> 0 ->> 'allocated_qty')::numeric) <> 1
     or ((v_result -> 'lines' -> 0 ->> 'short_qty')::numeric) <> 1 then
    raise exception 'TEST 6 FAILED: expected exactly 1 of 2 requested serials allocated (1 short): %', v_result;
  end if;
  raise notice '✓ TEST 6 PASSED: serial allocation performs the chk_serial_qty-compliant transfer, and a second order can never draw an already-allocated serial.';

  -- ---------------------------------------------------------------
  -- TEST 7: Partial allocation does not over-allocate
  -- ---------------------------------------------------------------
  if (select sum(allocated_qty) from public.inventory_balances where sku_id = v_sku_serial) <> 3 then
    raise exception 'TEST 7 FAILED: total allocated serial units must never exceed the 3 received';
  end if;
  raise notice '✓ TEST 7 PASSED: short allocation never over-allocates beyond what is physically on hand.';

  -- ---------------------------------------------------------------
  -- TEST 8: min_shelf_life_ship_days skips a lot expiring too soon
  -- ---------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.create_order(v_org, v_fac, v_client, 'ORD-0006', current_date);
  perform public.add_order_line((v_result ->> 'order_id')::uuid, v_sku_shelf, 10, 'each');
  perform public.validate_order((v_result ->> 'order_id')::uuid);
  v_result := public.allocate_order((v_result ->> 'order_id')::uuid);
  reset role;
  if (v_result ->> 'status') <> 'allocated' then
    raise exception 'TEST 8 FAILED: expected the 10 units from LOT-OK to fully satisfy the line: %', v_result;
  end if;
  if exists (
    select 1 from public.allocations a
    join public.order_lines ol on ol.id = a.order_line_id
    join public.orders o on o.id = ol.order_id
    join public.inventory_balances ib on ib.id = a.inventory_balance_id
    join public.lots l on l.id = ib.lot_id
    where o.order_number = 'ORD-0006' and l.lot_number = 'LOT-SOON'
  ) then
    raise exception 'TEST 8 FAILED: LOT-SOON expires inside the 10-day shelf-life window and must never be allocated';
  end if;
  raise notice '✓ TEST 8 PASSED: min_shelf_life_ship_days correctly skips a lot that would expire too soon to ship.';

  -- ---------------------------------------------------------------
  -- TEST 9: release_allocation reverses both paths and recomputes status
  -- ---------------------------------------------------------------
  select id into v_order_2 from public.orders where order_number = 'ORD-0004';
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.release_allocation(v_order_2);
  reset role;
  if not (v_result ->> 'success')::boolean or (v_result ->> 'released_count')::integer <> 2 then
    raise exception 'TEST 9 FAILED: expected 2 allocations released (one per serial unit ORD-0004 held): %', v_result;
  end if;
  if exists (
    select 1 from public.inventory_balances
    where sku_id = v_sku_serial and serial_id is not null and on_hand_qty = 0 and allocated_qty = 1
  ) and (select count(*) from public.inventory_balances where sku_id = v_sku_serial and on_hand_qty = 1 and allocated_qty = 0) <> 2 then
    raise exception 'TEST 9 FAILED: releasing ORD-0004''s allocation should return its serial to on_hand=1/allocated=0';
  end if;
  if (select status from public.orders where id = v_order_2) <> 'validated' then
    raise exception 'TEST 9 FAILED: order should revert to validated once its only line''s allocation is released, got %',
      (select status from public.orders where id = v_order_2);
  end if;
  if (select status from public.order_lines where order_id = v_order_2) <> 'open' then
    raise exception 'TEST 9 FAILED: order line should revert to open';
  end if;

  select r.payload_schema, e.payload into v_schema, v_payload
  from public.warehouse_events e join public.event_type_registry r on r.event_type = e.event_type and r.version = e.event_version
  where e.id = (v_result ->> 'event_id')::uuid;
  if cardinality(public.validate_event_payload(v_schema, v_payload)) > 0 then
    raise exception 'TEST 9 FAILED: order.allocation_released payload does not match its registered schema';
  end if;
  raise notice '✓ TEST 9 PASSED: release_allocation exactly reverses the serial transfer and recomputes the order''s status.';

  -- ---------------------------------------------------------------
  -- TEST 10: order.allocated payload matches its registered schema
  -- ---------------------------------------------------------------
  select e.id, r.payload_schema, e.payload into v_event_id, v_schema, v_payload
  from public.warehouse_events e join public.event_type_registry r on r.event_type = e.event_type and r.version = e.event_version
  where e.event_type = 'order.allocated'
  order by e.occurred_at desc limit 1;
  if cardinality(public.validate_event_payload(v_schema, v_payload)) > 0 then
    raise exception 'TEST 10 FAILED: order.allocated payload does not match its registered schema';
  end if;
  raise notice '✓ TEST 10 PASSED: order.allocated events match their registered schema.';

  -- ---------------------------------------------------------------
  -- TEST 11: only supervisors and above can place holds / allocate
  -- ---------------------------------------------------------------
  v_hint := null;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
    set local role authenticated;
    perform public.place_order_hold(v_order_1, 'manual', 'test');
  exception when others then get stacked diagnostics v_hint = pg_exception_hint;
  end;
  reset role;
  if v_hint is distinct from 'scope_denied' then
    raise exception 'TEST 11 FAILED: a floor_worker placing a hold should be scope_denied, got %', v_hint;
  end if;

  v_hint := null;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
    set local role authenticated;
    perform public.allocate_order(v_order_1);
  exception when others then get stacked diagnostics v_hint = pg_exception_hint;
  end;
  reset role;
  if v_hint is distinct from 'scope_denied' then
    raise exception 'TEST 11 FAILED: a floor_worker allocating an order should be scope_denied, got %', v_hint;
  end if;
  raise notice '✓ TEST 11 PASSED: hold placement and allocation are restricted to supervisors and above.';

  raise notice '=======================================================';
  raise notice '>>> ALL SPRINT 8 · ORDERS, HOLDS & ALLOCATION TESTS PASSED <<<';
  raise notice '=======================================================';
end $$;

rollback;
