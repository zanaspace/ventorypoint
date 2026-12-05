# VentoryPoint Warehouse Operating System
## Module Documentation: Inbound Receiving, ASNs & Directed Putaway

**Module**: Sprint 7 — Inbound: ASNs, Receiving & Putaway
**Primary Route(s)**: `/dashboard/inbound`, `/dashboard/inbound/[id]`, `/floor/receive`, `/floor/putaway`
**Parent PRD**: Phase 1 — Sprint 07 — Inbound Receiving and Putaway
**Status**: Implemented & Verified via Local Test Harness — Pending Migration Apply & Live-Database Verification
**Database Test Suite**: `supabase/tests/sprint07_inbound_receiving_and_putaway_suite.sql` (Passed 9/9 test groups, run against a local PGlite instance; not yet run against the live Supabase project)

---

### 1. Executive Summary

Sprint 7 governs how physical goods enter the warehouse — from pre-advised supplier shipments (**ASNs**) to dock check-in, tracking-class-aware floor receiving, LPN creation, and **Directed Putaway**. It builds on Sprint 5's inventory ledger (`receive_into`, `move_inventory`, `move_container`) and Sprint 6's floor-session infrastructure (`_floor_session`, the idempotent-wrapper pattern) rather than inventing new primitives for either.

Key capabilities delivered:
1. **ASN Management (`/dashboard/inbound`)**: Create ASNs, add lines one at a time or via CSV import (hand-rolled parser + per-row error array, same pattern as the existing catalog CSV import — no new library), and check an ASN in at the dock.
2. **Scan-to-Receive (`/floor/receive`)**: Pick an ASN (or start an unplanned receipt) → scan a SKU (resolves even a SKU never received before) → branch by tracking class — plain quantity, lot number + dates, or a one-at-a-time serial-scanning loop with client-side duplicate detection — → optionally mint a new LPN container → scan the dock location → receive.
3. **Over-Receipt Tolerance**: Receiving more than 5% over an ASN line's expected quantity flags that receipt line as an `exception`, blocking the receipt's close until a supervisor approves it from the dashboard.
4. **Directed Putaway (`/floor/putaway`)**: Lists pending putaway tasks created automatically by each receive; a suggestion engine ranks one location per task (prefer an existing bin already holding the same SKU/lot → an empty bin matching temperature class → any empty receivable bin) with a human-readable reason, which the worker can accept or override by scanning a different location.
5. **Receipt Close & OS&D**: Closing a receipt from the dashboard blocks on any unresolved exception line, otherwise closes remaining open lines, computes the over/short discrepancy summary, and the dashboard offers it as a CSV download.

---

### 2. Database Architecture

#### 2.1 New Tables

```
asns 1───* asn_lines                 (dashboard-managed; direct RLS CRUD, no RPC needed)
receipts 1───* receipt_lines 1───* putaway_tasks   (written only through the RPCs below)
org_lpn_counters                     (one row per org; backs generate_lpn)
```

* **`asns` / `asn_lines`**: Plain RLS-protected tables — created and edited directly by the dashboard (`supabase.from("asns").insert(...)`), the same pattern already used for `skus`/`locations`. No RPC was needed for basic CRUD or CSV import.
* **`receipts` / `receipt_lines` / `putaway_tasks`**: `INSERT`/`UPDATE`/`DELETE` revoked from `anon`/`authenticated` directly — every write here needs atomicity or validation a plain insert can't give (quantity accumulation, over-receipt tolerance, idempotent replay, OS&D computation), so these are written only through the RPCs below. `receipt_lines` is one row per `(receipt, sku)`: `received_qty` accumulates across repeated `floor_receive_line` calls; a receipt with multiple lots of the same SKU keeps only the first-seen lot on the summary row (the full per-lot trail still lives in `inventory_transactions`/`lots`).
* **`org_lpn_counters`**: Backs `generate_lpn(organization_id, facility_id)`, a simple atomic `INSERT ... ON CONFLICT DO UPDATE` counter — no LPN-generation sequence or container-creation RPC existed before this sprint.

#### 2.2 RPCs

| Function | Caller | Purpose |
| :--- | :--- | :--- |
| **`floor_resolve_sku`** | floor (`anon`) | Wraps Sprint 4's `resolve_barcode` (granted only to `authenticated`) so a floor worker can look up a SKU by barcode/code even if it has never been received before — `floor_where_is_it` only finds SKUs that already carry stock. |
| **`floor_list_open_asns`** | floor | Lists `checked_in`/`receiving` ASNs at the worker's facility for the "start receiving" picker (`asns` is `authenticated`-only via RLS). |
| **`floor_open_receipt`** | floor | Opens (or reuses) a receipt for a facility, optionally against an ASN; flips the ASN to `receiving`. |
| **`floor_receive_line`** | floor | The core receiving RPC: converts the scanned UoM to eaches via `sku_uoms.conversion_factor`, checks for an already-active duplicate serial, optionally mints an LPN via `generate_lpn`, calls `receive_into`, accumulates the `receipt_lines` row, applies the 5% over-receipt tolerance check, writes `receipt.line_received`, and stages a `putaway_tasks` row — all idempotent on a client-supplied key, same savepoint pattern as Sprint 6's `floor_move_inventory`. |
| **`floor_list_pending_putaway`** | floor | Lists a facility's pending putaway tasks. |
| **`floor_putaway_suggest`** | floor | The suggestion engine (§2.3). |
| **`floor_putaway_complete`** | floor | Moves the task's quantity or container from its dock location to the chosen location (via `move_inventory`/`move_container`), marks the task complete, writes `putaway.completed`. Idempotent. |
| **`close_receipt`** | dashboard (`authenticated`) | Blocks on any `exception` line; otherwise closes remaining open lines, computes the over/short summary, writes `receipt.closed`. |
| **`approve_receipt_exception`** | dashboard | Supervisor-only: accepts an over-receipt exception as-is. |

#### 2.3 Putaway Suggestion Priority Chain

New logic — nothing existed to reuse — built directly on Sprint 3's location model (`location_type`, `lane_rotation_rule`, `temperature_class`, `mixed_sku_allowed`/`mixed_lot_allowed`, `receivable`), which was already rich enough for this but unread by any suggestion logic until now:

1. An existing location already holding the same SKU/lot, with `temperature_class` matching the SKU and `mixed_sku_allowed`/`mixed_lot_allowed` respected — excluding the task's own dock/staging location (a bug caught by the test suite: the dock itself still holds the balance at suggestion time, and was wrongly matching this branch until excluded).
2. An empty `receivable` location matching the SKU's `temperature_class`.
3. Any other empty `receivable` location in the facility, as an overflow fallback.

#### 2.4 `receive_into`'s Event Gap (Confirmed, Not Fixed In Place)

`receive_into` (Sprint 5) does the hard inventory work — lot upsert, serial insert, balance/transaction writes — but never calls `_record_inventory_event`, so on its own it writes no `warehouse_events` row (confirmed: all 7 of that file's `_record_inventory_event` call sites fall outside `receive_into`'s body). Per the "never edit applied migrations" rule it is not touched here; `floor_receive_line` calls it and then writes `receipt.line_received` itself, the same way `close_receipt` and `floor_putaway_complete` write their own events around `move_inventory`/`move_container`.

`receive_into`'s serial upsert (`ON CONFLICT ... DO UPDATE`) also does not reject a serial number already active elsewhere — it silently resurrects it. `floor_receive_line` checks `serials` joined to `inventory_balances` itself, before calling `receive_into`, to satisfy the PRD's "a serial already in stock anywhere is rejected as a duplicate" acceptance criterion. Neither of these is an edit to `receive_into` itself.

---

### 3. Frontend Architecture

```
apps/web/src/app/floor/
  actions.ts                      — extended with the 7 new floor RPC wrappers
  page.tsx                        — Receive and Put Away tiles now live
  receive/
    use-receive-flow.ts           — Scan-to-Receive state machine (own hook, see §4)
    receive-client.tsx
    page.tsx
  putaway/
    use-putaway-flow.ts           — Scan-to-Putaway state machine (own hook, see §4)
    putaway-client.tsx
    page.tsx

apps/web/src/app/dashboard/inbound/
  actions.ts                      — ASN/line CRUD, CSV import, close/approve wrappers
  page.tsx, components/inbound-client.tsx       — ASN list + create modal
  [id]/page.tsx, [id]/components/asn-detail-client.tsx
                                   — lines, CSV import, check-in, receipts, OS&D CSV download
```

---

### 4. Known Deviations & Deferred Scope

* **No generic flow engine**, same decision as Sprint 6: Receive and Put Away are each their own hook (`use-receive-flow.ts`, `use-putaway-flow.ts`) rather than factored into a shared multi-flow engine. A third and fourth flow (Sprint 9+) may justify that abstraction; two more one-off flows still don't.
* **One putaway task per receive call, not per serial**: a serialized receive of 20 units creates a single `putaway_tasks` row with `quantity = 20` rather than 20 individual tasks. The suggestion engine still works at the batch level; per-serial putaway granularity was judged out of scope for this pass.
* **No LPN/pallet label printing wired into `/floor/receive` yet**: the RPC layer generates and stores the LPN (`generate_lpn`, `containers` row), but the receive flow doesn't yet call Sprint 6's `printer.ts` connector to print it — the worker sees the LPN on screen but no physical label. Flagged rather than silently assumed done.
* **Receipt-line matching is per-SKU, not per-lot**: see §2.1 — a receipt with two different lots of the same SKU accumulates both into one `receipt_lines` row, keeping only the first-seen lot on that summary row.
* **Vendor ASN import, EDI, SSCC pallet receiving, API-created ASNs**: explicitly out of scope per the PRD itself (Phase 2 / Sprint 13).
* **Not verifiable in this environment**: an end-to-end run against the live Supabase project (the migration below needs to be applied to the hosted database first), and a physical Zebra printer for the deferred label-printing step above.

---

### 5. Verification & Automated Test Suite

The suite in [`supabase/tests/sprint07_inbound_receiving_and_putaway_suite.sql`](file:///c:/Users/CI-STAFF/Documents/ventorypoint/supabase/tests/sprint07_inbound_receiving_and_putaway_suite.sql) was run against the same from-scratch local PGlite harness used for every prior sprint's suite, applying all 25 project migrations in order. **It has not yet been run against the live Supabase project.**

* **Test 1 / 1b**: `floor_open_receipt` against an ASN flips it to `receiving`; `floor_resolve_sku` finds a SKU by code that has never been scanned before.
* **Test 2**: 10 cases of a 12-each SKU adds 120 eaches (UoM conversion), and receiving past the 5% over-receipt tolerance flags the line as an `exception`.
* **Test 3**: `floor_receive_line` idempotent replay — same key, no double receipt.
* **Test 4**: Serialized receiving requires distinct serials; a serial already active elsewhere is rejected as `duplicate_serial`.
* **Test 5**: `close_receipt` is blocked while an exception line is unresolved (`VP073`), then succeeds with the correct over/short summary once `approve_receipt_exception` clears it.
* **Test 6 / 7**: `floor_putaway_suggest` prefers an empty matching bin first, then the bin already holding the SKU on a second batch; `floor_putaway_complete` moves inventory, marks the task complete, and replays idempotently.
* **Test 8**: Facility-scope access is enforced on the new floor RPCs.
* **Result**: **100% Passed (9/9 Test Groups)**, local harness only.

Frontend verification: `tsc --noEmit` and `eslint` pass cleanly on every new/touched file (two pre-existing lint findings in `app-shell.tsx`, unrelated to this sprint's changes, were confirmed via `git stash` to predate it). `/floor/receive`, `/floor/putaway`, and `/dashboard/inbound` were confirmed to compile and respond under `pnpm --filter web dev` with no server errors.

---

### 6. Post-Sprint Updates (2026-12-05)

* **Camera barcode scanning**: `/floor/receive` (scan-sku, scan-serials, scan-location steps) and `/floor/putaway` (scan-location step) now use the shared `ScanPrompt` component (`apps/web/src/components/floor/scan-prompt.tsx`, introduced alongside this), wiring in the `CameraScanner` that already existed for badge login/catalog/location lookups, plus an explicit "Confirm" button — see Sprint 6's doc §7 for the full rationale. No backend changes.
* **Fixed — `InboundHelpTooltip` truncated its own content**: the tooltip panel clamped to a computed `maxHeight` with `overflow-hidden` on the whole panel, so content past that height (e.g. the "How to do it" steps) was silently cut off instead of scrollable. Changed to a flex column with a `shrink-0` header and a scrollable body (`min-h-0 overflow-y-auto`) — the same bug and fix applied to the Catalog, Inventory, and Orders hover-guide tooltips.
