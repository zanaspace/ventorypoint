# VentoryPoint Warehouse Operating System
## Module Documentation: Outbound Orders, Validation Holds & Atomic Allocation

**Module**: Sprint 8 — Orders, Holds & Allocation
**Primary Route(s)**: `/dashboard/orders`, `/dashboard/orders/[id]`
**Parent PRD**: Phase 1 — Sprint 08 — Orders, Holds and Allocation
**Status**: Implemented & Verified via Local Test Harness — Pending Migration Apply & Live-Database Verification
**Database Test Suite**: `supabase/tests/sprint08_orders_holds_and_allocation_suite.sql` (Passed 11/11 test groups, run against a local PGlite instance; not yet run against the live Supabase project)

---

### 1. Executive Summary

Sprints 1–7 got inventory *in* (SKUs, lots/serials, locations, receiving, putaway), but nothing yet consumed it. Sprint 8 closes that loop: client orders land as rows, pass validation, can be placed on and released from a hold, and get atomically **allocated** against `inventory_balances` using each SKU's configured rotation rule — with every transition recorded as a `warehouse_events` row for the audit trail the rest of the system already relies on.

Key capabilities delivered:
1. **Order Lifecycle (`/dashboard/orders`)**: Create a draft order for a client/facility, add lines (quantities always converted and stored in each-equivalent units via `sku_uoms.conversion_factor`), then validate it.
2. **Row-Level Validation (`validate_order`)**: Collects every line problem (inactive SKU, cross-client SKU, non-positive quantity, no lines) into one error list instead of blocking line-by-line — the same per-row-error convention as the Sprint 7 ASN CSV importer.
3. **Holds (`place_order_hold` / `release_order_hold`)**: Manager-only; a hold immediately flips the order to `held` and records its pre-hold status so stacked holds unwind back to the order's real prior state, not just to `'held'`.
4. **Atomic Allocation Engine (`allocate_order`)**: For each open/short line, locks candidate `inventory_balances` rows with `SELECT ... FOR UPDATE`, ordered by the SKU's `rotation_rule` (FIFO/FEFO/LIFO), skips lots that would violate `min_shelf_life_ship_days`, and performs either a serial's atomic 1-unit transfer or a non-serial's bounded decrement — so two concurrent allocation attempts against the same scarce stock can never both succeed in over-allocating it.
5. **Release (`release_allocation`)**: Exactly reverses the serial-transfer / non-serial-decrement writes for one line or a whole order, and recomputes the order's overall status from its lines' resulting states.

Scope was deliberately trimmed from the PRD's full picture — see §4.

---

### 2. Database Architecture

#### 2.1 New Tables

```
orders 1───* order_lines
orders 1───* order_holds
order_lines 1───* allocations  →  inventory_balances (ON DELETE RESTRICT)
```

All four tables are RPC-written only: `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE` revoked from `anon`/`authenticated` directly, same convention as `receipts`/`receipt_lines`/`putaway_tasks` in Sprint 7 — every write here needs validation, row-locking, or atomicity a plain RLS insert can't give.

| Table | Purpose |
| :--- | :--- |
| **`orders`** | Header: `organization_id`, `facility_id`, `client_account_id`, `order_number` (unique per org), `status` (`draft`/`validated`/`held`/`allocated`/`partially_allocated`/`cancelled`/`fulfilled`), `requested_ship_date`, `notes`. |
| **`order_lines`** | `sku_id`, `requested_qty`/`allocated_qty` (always each-equivalent units), `uom_level` (the unit the line was *entered* in), `status` (`open`/`allocated`/`short`/`cancelled`). One row per `(order_id, sku_id)` — repeated `add_order_line` calls for the same SKU accumulate onto it. |
| **`order_holds`** | `hold_type` (`credit`/`fraud`/`inventory`/`manual`/`compliance`), `reason`, `status` (`active`/`released`), and critically `prior_status` — the order's status immediately before this hold was placed, so `release_order_hold` can restore the real pre-hold state even when holds are stacked. |
| **`allocations`** | One row per `inventory_balances` draw consumed by a line (`inventory_balance_id`, `lot_id`, `serial_id`, `quantity`, `status`) — gives `release_allocation` and the audit trail an exact link back to what was reserved, instead of a reconstructed guess. |

#### 2.2 The `chk_serial_qty` Transfer Mechanic

`inventory_balances.chk_serial_qty` (Sprint 5) only allows a serial row to hold `on_hand_qty`/`allocated_qty` in `{0,1}` with their sum `≤ 1`. Allocating a serial is therefore never an independent increment — it is an atomic transfer in one guarded `UPDATE`:

```sql
UPDATE inventory_balances
SET on_hand_qty = on_hand_qty - 1, allocated_qty = allocated_qty + 1
WHERE id = ... AND on_hand_qty = 1 AND allocated_qty = 0;
```

The `WHERE` guard (checked even though the row is already locked by the enclosing `FOR UPDATE`) makes the write itself race-safe, not just the lock. `release_allocation` reverses the same transfer exactly. A non-serial row's available quantity is `GREATEST(on_hand_qty - allocated_qty, 0)` everywhere — this is the same number the new Inventory "Available" column (§3.2) displays.

#### 2.3 RPCs

All `SECURITY DEFINER`, `SET search_path = public`, granted to `authenticated, service_role` only (this sprint is entirely dashboard-side — no floor-session RPCs).

| Function | Access | Purpose |
| :--- | :--- | :--- |
| **`create_order`** | any active non-`client_user` member | Validates facility/client scope, inserts the draft order, writes `order.created`. |
| **`add_order_line`** | member | Converts the entered quantity to each-equivalent units, accumulates onto an existing line for the same SKU. Hard-blocks a cross-client SKU immediately; an *inactive* SKU is intentionally **not** blocked here — that check is deferred to `validate_order`'s batch error list, matching the Sprint 7 CSV-import per-row-error convention. |
| **`validate_order`** | member | Collects every row problem into a `text[]` and returns `{success:false, errors:[...]}` without raising; moves `draft → validated` only once clean. |
| **`place_order_hold`** | manager (owner/admin/ops_manager/supervisor) | Captures the order's current status into `prior_status`, flips it to `held`, writes `order.hold_placed`. |
| **`release_order_hold`** | manager | Once no other hold on the order is still active, restores `orders.status` to the **earliest** non-`held` `prior_status` among all that order's holds — correct even when holds were stacked. Writes `order.hold_released`. |
| **`allocate_order`** | manager | The allocation engine (§2.4). Requires `status IN ('validated','partially_allocated')` and no active hold. |
| **`release_allocation`** | manager | Reverses one line's or a whole order's active allocations, resets touched lines to `open`, recomputes the order's status, writes `order.allocation_released`. |

#### 2.4 Allocation Engine Walkthrough (`allocate_order`)

For each of the order's `open`/`short` lines, in one transaction:

1. Select candidate `inventory_balances` rows at the order's facility for that SKU, `status = 'available'`, with on-hand stock to give — ordered by the SKU's `rotation_rule`:
   * **FEFO** — `lots.expiry_date ASC NULLS LAST`
   * **FIFO** / **customer_lot** — `coalesce(lots.first_received_at, balance.created_at) ASC NULLS LAST`
   * **LIFO** — the same column `DESC NULLS LAST`
2. Skip any lot whose `expiry_date` would leave fewer than the SKU's `min_shelf_life_ship_days` before the order's `requested_ship_date`.
3. Lock each candidate with `SELECT ... FOR UPDATE` before writing to it.
4. Consume a serial row via the atomic transfer (§2.2), or a non-serial row via `LEAST(remaining, available)`.
5. Insert one `allocations` row per balance consumed; update the line's `allocated_qty`/`status` (`allocated` if fully covered, `short` if not).
6. Roll the order up to `allocated` (every line full) or `partially_allocated` (some lines short); write `order.allocated` with a full per-line breakdown in the payload.

**`customer_lot` reduces to the same ordering as `fifo`**: every SKU already belongs to exactly one `client_account_id` in this schema, so "pin to this order's client" is already guaranteed by the `sku_id` filter itself — there is no multi-client stock pool to disambiguate within one SKU's lots. This is a deliberate, documented simplification, not a silent gap.

#### 2.5 Event Types

`order.created` / `order.hold_placed` / `order.hold_released` already existed in `event_type_registry` since Sprint 2 — their `payload_schema` was reused as-is (`order.hold_placed`/`order.hold_released` expect `reason_code` and an optional `note`, which the new RPCs map from `hold_type`/`reason` and `notes`). Only `order.allocated` and `order.allocation_released` are new rows, added with the same `INSERT ... ON CONFLICT (event_type, version) DO UPDATE` pattern used in every prior sprint.

---

### 3. Frontend Architecture

```
apps/web/src/app/dashboard/orders/
  actions.ts                        — getOrders/getOrderDetail + 7 RPC wrappers
  page.tsx, components/orders-client.tsx
                                     — order list, status filter, create-order modal
  [id]/page.tsx, [id]/components/order-detail-client.tsx
                                     — lines, add-line modal, validate/hold/allocate/release
                                       actions, allocation breakdown, hold history

apps/web/src/components/order-help-tooltip.tsx
                                     — hover-guide tooltips (order status, hold types,
                                       allocation, rotation rules), same pattern as
                                       InboundHelpTooltip
```

#### 3.1 Order Detail Page

The order detail page is the operational center of this sprint: an amber hold banner appears whenever an active hold exists (with a one-click "Release Hold"), the action bar conditionally shows "Add Line"/"Validate Order" only in `draft`, "Allocate" only once `validated`/`partially_allocated` with no active hold, and each line that carries an active allocation shows its exact lot/serial/location breakdown inline, with a per-line "Release" action.

#### 3.2 Inventory "Available" Column

`apps/web/src/app/dashboard/inventory/components/inventory-client.tsx` gained an **Available** column (desktop table) and line (mobile card), computed client-side as `GREATEST(on_hand_qty - allocated_qty, 0)` — additive alongside the existing On-Hand/Allocated display, not a replacement. This is the same number allocation itself reserves against, so a user can now see what's actually sellable, not just what's physically on a shelf.

---

### 4. Known Deviations & Deferred Scope

* **No picking/packing/shipping states**: the PRD's full state machine (`released → picking → picked → packing → packed → shipped`) is explicitly out of scope — that belongs to Sprint 9 (Waves & Picking) and Sprint 10 (Pack & Ship). This sprint stops at `allocated`/`partially_allocated`.
* **No channel ingestion (Shopify/Amazon/WooCommerce/CSV/API)**: orders are created manually from the dashboard only. Multi-channel order import is Sprint 12/13 per the PRD roadmap.
* **`customer_lot` rotation reduces to `fifo`'s ordering** — see §2.4. Documented, not silently assumed.
* **Concurrency is only verified at SQL-transaction-correctness level** (the `SELECT ... FOR UPDATE` locking logic itself), not under real concurrent traffic — this environment cannot simulate many simultaneous `allocate_order` calls against the same scarce stock.
* **VP100's "active hold" check in `allocate_order` is effectively defensive/unreachable in normal use**: `place_order_hold` already moves the order to `held`, so the earlier "must be validated" status check (`VP099`) fires first in practice. The check is kept as a defense-in-depth guard, not removed.
* **Not verifiable in this environment**: an end-to-end run against the live Supabase project (the migration needs to be applied to the hosted database first), and a real concurrent-traffic allocation race.

---

### 5. Verification & Automated Test Suite

The suite in [`supabase/tests/sprint08_orders_holds_and_allocation_suite.sql`](file:///c:/Users/CI-STAFF/Documents/ventorypoint/supabase/tests/sprint08_orders_holds_and_allocation_suite.sql) was run against the same from-scratch local PGlite harness used for every prior sprint's suite, applying all 25 project migrations in order. **It has not yet been run against the live Supabase project.**

* **Test 1a/1b**: Order create → add lines → validate happy path, and row-level validation errors (inactive SKU, cross-client SKU, zero/negative quantity).
* **Test 2**: A hold blocks allocation (`VP099`, since the hold already moved the order out of `validated`); releasing the hold restores its pre-hold status and allocation proceeds.
* **Test 3 / 4 / 5**: FIFO allocation draws the oldest-received lot first, FEFO draws nearest-expiry first, LIFO draws the newest-received lot first — each verified with explicitly staggered `first_received_at` timestamps (see note below).
* **Test 6**: Serial allocation performs the exact `chk_serial_qty`-compliant atomic transfer, and a second attempt to allocate an already-allocated serial is correctly skipped, not double-allocated.
* **Test 7**: Requesting more than available stock marks the line `short` and the order `partially_allocated`, with no over-allocation.
* **Test 8**: A lot that would violate `min_shelf_life_ship_days` against the order's `requested_ship_date` is correctly skipped as a candidate.
* **Test 9**: `release_allocation` exactly reverses both the serial-transfer and non-serial-decrement paths, re-opens the line, and recomputes the order's status.
* **Test 10**: Every new/reused event type's payload conforms to its registered `payload_schema` via `validate_event_payload()`.
* **Test 11**: Manager-only RPCs (holds, allocation, release) correctly reject a non-manager caller.
* **Result**: **100% Passed (11/11 Test Groups)**, local harness only.

One harness-specific fixture detail worth recording: Postgres freezes `now()` for an entire enclosing transaction, so two `receive_into` calls inside the same test transaction get *identical* `first_received_at` timestamps unless explicitly staggered — the FIFO/LIFO test fixtures force this with explicit `UPDATE ... SET first_received_at = now() - interval '...'` statements after each receipt, so the rotation-order assertions are deterministic rather than coincidental.

Frontend verification: `tsc --noEmit` passes cleanly across the whole app, and `eslint` passes with **zero** errors or warnings on every new file this sprint added (`orders/actions.ts`, `orders/page.tsx`, `orders/components/orders-client.tsx`, `orders/[id]/page.tsx`, `orders/[id]/components/order-detail-client.tsx`, `order-help-tooltip.tsx`). The two pre-existing findings in `app-shell.tsx` and `inventory-client.tsx` (confirmed via `git diff --stat` to be untouched by this sprint's edits beyond the new nav entry and Available column) predate this sprint.

**Not verifiable in this environment**: an interactive manual browser walkthrough (create an order, place/release a hold, allocate against FIFO/FEFO SKUs, release an allocation) — this session had no browser-automation tool available, only `curl` against the already-running dev server, which confirmed the new routes redirect unauthenticated requests to `/login` (i.e., compile and respond) rather than erroring. A full click-through is left for the user's own session.

---

### 6. Post-Build Fixes (2026-12-05, caught in the user's own manual walkthrough)

Both of the following are exactly the kind of visual/layout defect `tsc`/`eslint` cannot catch, surfaced once the user actually clicked through the new UI:

* **Fixed — `OrderHelpTooltip` truncated its own content**: the tooltip panel clamped to a computed `maxHeight` with `overflow-hidden` on the whole panel, so content past that height (e.g. the "How to do it" steps shown on the Client field in the New Order modal) was silently cut off instead of scrollable. Changed to a flex column with a `shrink-0` header and a scrollable body (`min-h-0 overflow-y-auto`) — the same bug and fix applied to the Inbound, Catalog, and Inventory hover-guide tooltips.
* **Fixed — Add Order Line / Place Hold modals had no padding**: both forms were passed straight into the shared `Modal` component's content area, which has no padding of its own by design (every other modal in the app, e.g. `EditAsnModal`, adds `p-6` to its own `<form>`) — missed when these two were built, so fields sat flush against the modal's edges. Added `p-6` to both forms in `order-detail-client.tsx`.
