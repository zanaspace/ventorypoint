# VentoryPoint Warehouse Operating System
## Module Documentation: Web Floor Workspace (Scanning, Feedback, Printing)

**Module**: Sprint 6 — Web Floor Workspace  
**Primary Route(s)**: `/floor`, `/floor/move`, `/floor/where-is-it`, `/floor-login`, `/dashboard/settings/devices`  
**Parent PRD**: Phase 1 — Sprint 06 — Web Floor Workspace  
**Status**: Implemented & Verified via Local Test Harness — Pending Migration Apply & Live-Database Verification  
**Database Test Suite**: `supabase/tests/sprint06_floor_workspace_suite.sql` (Passed 10/10 test groups, run against a local PGlite instance; not yet run against the live Supabase project)  

---

### 1. Executive Summary

Sprint 6 builds the browser-based **Warehouse Floor Mode** (`/floor`) that powers the **15-Minute Rule** (a new temp worker becomes productive in under 15 minutes without classroom training). It reuses the floor-session and event-write infrastructure from Sprint 2 and the inventory RPCs from Sprint 5, adding a floor-session-aware wrapper layer in front of them plus a new scan-driven frontend.

Key capabilities delivered:
1. **Floor Mode Shell (`/floor`)**: Station header (worker, facility, printer status, online/offline + queued-moves indicator), idle auto-lock after 2 minutes of inactivity, and a quick-switch overlay for shared stations — all reusing the existing badge+PIN login flow rather than inventing a second auth path. Task home shows tiles for `Receive`, `Put Away`, `Pick`, `Pack`, `Count`, `Move`, and `Where Is It`; only `Move` and `Where Is It` are live in this sprint, the rest render disabled with the sprint that will unlock them.
2. **Hardware Wedge & GS1-128 Scanner Service**: A shared `useScannerInput` hook captures rapid keystroke bursts (`< 35ms` inter-key gap) from USB/Bluetooth handheld scanners, generalized from the buffering logic already shipped in `/floor-login`. A standalone GS1 parser (`gs1-parser.ts`) decodes Application Identifiers `01` (GTIN), `10` (Lot), `11` (Mfg Date), `17` (Expiry Date), and `21` (Serial).
3. **Scan-to-Move Flow (`/floor/move`)**: Scan source location (or an LPN to move a whole container) → scan the item → confirm quantity → scan destination → atomic `move_inventory` / `move_container`. Built as a dedicated flow hook rather than a generic flow engine (see §6).
4. **Where Is It (`/floor/where-is-it`)**: Organization- and facility-scoped lookup by SKU, barcode, lot, serial, or LPN, returning location path, container, and expiry status.
5. **Unmistakable Audio-Visual & Haptic Feedback**: Web Audio API chimes for success/warning, a full-screen red error lock requiring explicit acknowledgement before the worker can continue, and `navigator.vibrate` haptics.
6. **Offline Scan Queue & Safe Replay**: An IndexedDB-backed queue (`offline-queue.ts`) persists moves made while offline and replays them with exponential backoff on reconnect, keyed by a client-generated idempotency key the server-side RPCs already know how to de-duplicate.
7. **Printer Binding & Label Printing**: Each station can be bound to a Zebra Browser Print connector or a PDF-only fallback; printing always falls back to the browser's native print dialog (reusing Sprint 3's label-print pattern) when no physical printer is detected.
8. **Device Admin Extensions**: `/dashboard/settings/devices` now has a **station type** field (which floor flow a terminal is set up for) and a **default printer** assignment per device, plus a small printers management panel — extending the existing devices page rather than adding a new screen.

---

### 2. Database Architecture

#### 2.1 New Tables

* **`printers`**: Per-facility label printer registry. `connector_type` is `'browser_print'` or `'pdf_only'`; a partial unique index enforces at most one default printer per facility.
* **`floor_devices.station_type`** *(new column)*: `'generic' | 'receive' | 'putaway' | 'pick' | 'pack' | 'count' | 'move'` — which floor flow a terminal is set up for. Distinct from the pre-existing `device_type` (hardware kind).
* **`floor_devices.default_printer_id`** *(new column)*: References `printers`, `ON DELETE SET NULL`.
* **`floor_monitoring_notices`** / **`floor_monitoring_acknowledgements`**: Per-organization (optionally per-facility) notice text shown on first use of a station; acknowledgements are per-worker and written only through a security-definer RPC (`INSERT`/`UPDATE`/`DELETE` revoked from `anon`/`authenticated` directly on the table).

#### 2.2 Floor-Session RPCs (all `SECURITY DEFINER`, granted to `anon, authenticated`)

| Function | Signature Summary | Operational Effect |
| :--- | :--- | :--- |
| **`floor_get_station`** | `(session_token)` | Returns the bound device's station type, facility, printer, and any unacknowledged monitoring notice, for the shell header. |
| **`floor_acknowledge_monitoring_notice`** | `(session_token, notice_id)` | Idempotent (`ON CONFLICT DO NOTHING`) acknowledgement insert. |
| **`floor_move_inventory`** | `(session_token, idempotency_key, from_location, from_container, to_location, to_container, sku, lot, serial, qty, facility, status, reason, notes)` | Validates session/device/facility scope, then wraps `move_inventory` and an idempotency-key insert in one implicit savepoint — a losing concurrent replay rolls back cleanly and returns `status: 'duplicate'` instead of double-moving stock. |
| **`floor_move_container`** | `(session_token, idempotency_key, lpn, to_location, to_parent_container, facility, notes)` | Same pattern wrapping `move_container`. |
| **`floor_where_is_it`** | `(session_token, query, facility)` | **Reimplemented**, not a thin wrapper — scoped to the session's `organization_id` and facility access, where the underlying `where_is_it()` has no such filter (see §3). |
| **`floor_resolve_location`** | `(session_token, code, facility)` | Resolves a scanned code to a location even when it holds no stock — needed for Scan-to-Move's destination scan, since `floor_where_is_it` only surfaces locations that already carry inventory. |

---

### 3. Security Findings (Discovered and Addressed This Sprint)

Hardening the floor-session surface surfaced two issues in existing code, both addressed as part of this migration:

1. **Fixed — `anon`-callable inventory RPCs.** Sprint 5's `move_inventory`, `move_container`, `adjust_inventory`, `approve_inventory_adjustment`, `reject_inventory_adjustment`, `change_inventory_status`, `receive_into`, `where_is_it`, `get_item_timeline`, `evaluate_expiry_statuses`, and `reconcile_inventory_balances` were never revoked from `PUBLIC`, so an unauthenticated `anon` caller could invoke them directly, bypassing floor-session and org scoping entirely. Supabase's default-privilege mechanism grants `EXECUTE` directly to `anon`/`authenticated`/`service_role`, not merely via `PUBLIC` membership, so the fix explicitly names `anon` in the `REVOKE` (matching the pattern already used in `event_write_api.sql`). Verified by `sprint06_floor_workspace_suite.sql` Test 9.
2. **Flagged, not fixed — cross-organization access by authenticated users.** None of the functions above check that an authenticated caller's organization/facility membership matches the IDs passed in, so a user authenticated into one org could still invoke them against another org's IDs. Fixing this changes internal behavior for existing dashboard callers too, so it was left for a dedicated review rather than folded into this grants-only hardening pass.
3. **Fixed — floor routes unreachable behind the dashboard auth gate.** The global request middleware (`src/proxy.ts` / `src/utils/supabase/middleware.ts`) did not list `/floor` as a public path, so a real floor worker (badge+PIN session, no Supabase Auth session) would have been redirected to `/login` before ever reaching the workspace's own session guard. Added `/floor` alongside the existing `/floor-login` exception.

---

### 4. Frontend Architecture

```
apps/web/src/lib/floor/          — pure logic, no React
  gs1-parser.ts                  — GS1-128 Application Identifier parsing
  barcode-classify.ts            — first-pass scan classification (badge/gs1/lpn/raw)
  scanner-input.ts                — useScannerInput() wedge-scanner burst detection
  feedback.ts                     — useFloorFeedback() audio/haptic/visual state
  offline-queue.ts                — IndexedDB queue + useOfflineQueue() hook
  printer.ts                      — Zebra Browser Print + PDF-fallback connector

apps/web/src/components/floor/   — shared floor-mode UI (dark theme, large touch targets)
  station-header.tsx, floor-shell.tsx, task-tile.tsx, location-card.tsx,
  product-card.tsx, qty-entry.tsx, lpn-chip.tsx, lot-expiry-badge.tsx,
  feedback-overlay.tsx, confirm-exception-sheet.tsx

apps/web/src/app/floor/
  layout.tsx                      — session guard + station header + monitoring-notice gate
  actions.ts                      — server actions wrapping the floor-session RPCs
  page.tsx                        — task home
  move/use-move-flow.ts           — Scan-to-Move state machine (dedicated hook, see §6)
  move/move-client.tsx
  where-is-it/where-is-it-client.tsx
```

---

### 5. Verification & Automated Test Suite

The test suite in [`supabase/tests/sprint06_floor_workspace_suite.sql`](file:///c:/Users/CI-STAFF/Documents/ventorypoint/supabase/tests/sprint06_floor_workspace_suite.sql) was run against a from-scratch local PGlite harness (Postgres 17 in Node, with Supabase's `anon`/`authenticated`/`service_role` roles and `auth.uid()` stubbed) applying all 23 project migrations in order. **It has not yet been run against the live Supabase project.**

* **Test 1**: Station binding reports facility, printer, and an unacknowledged monitoring notice.
* **Test 2**: Monitoring notice acknowledgement is idempotent and clears the gate.
* **Test 3/4**: `floor_move_inventory` happy path, and a replay with the same idempotency key moves nothing twice.
* **Test 5**: Moves outside the worker's facility access are rejected (`scope_denied`).
* **Test 6**: A supervisor-blocked device cannot move inventory; unblocking (and re-authenticating, since blocking revokes the live session) restores it.
* **Test 7**: `floor_move_container` happy path, and a replay returns a clean `duplicate` status instead of hitting `move_container`'s own "already at target" exception.
* **Test 8**: `floor_where_is_it` never crosses organizations and respects facility access.
* **Test 9**: Raw `move_inventory`/`move_container` are unreachable by `anon` directly — only the `floor_*` wrappers are granted (validates the §3.1 fix).
* **Test 10**: `floor_resolve_location` finds empty bins by code and respects facility access.
* **Result**: **100% Passed (10/10 Test Groups)**, local harness only.

Frontend verification: all `/floor/*` routes were confirmed to compile and render under `pnpm --filter web dev` (session-guard redirect confirmed via Next.js's streaming meta-refresh mechanism), and the full `apps/web` TypeScript build and ESLint pass cleanly with no errors.

---

### 6. Known Deviations & Deferred Scope

* **No generic flow engine.** The original plan called for a declarative `flow-engine.ts` driving multiple scan flows. Since Move is the only scan-driven flow that exists yet, that would have been pure indirection; Scan-to-Move is built as its own hook (`use-move-flow.ts`) instead. A future multi-flow engine can be factored out of it once Sprint 7+ adds a second flow.
* **Deferred to later sprints / out of scope for code**: full `next-intl` i18n catalog wiring (English strings shipped as plain constants for now), spoken-prompt text-to-speech / full screen-reader parity beyond semantic HTML + ARIA, the physical device test matrix, and the 5-participant first-time-user usability test. QZ Tray was not integrated; Zebra Browser Print + PDF fallback were used instead, behind the same connector interface so QZ Tray could be added later if needed.
* **Not verifiable in this environment**: a physical Zebra printer, and an end-to-end login against the live Supabase project (the migration above needs to be applied to the hosted database first).

---

### 7. Post-Sprint Update (2026-12-05): Camera Barcode Scanning

`/floor/move` and `/floor/where-is-it` originally accepted scans only from a hardware keyboard-wedge scanner via `useScannerInput`, with no way to confirm a typed/scanned code other than an on-screen keyboard's Enter key — not discoverable on a touchscreen device with no attached scanner. Added, no backend/RPC changes:

* **`apps/web/src/components/floor/scan-prompt.tsx`** (new, shared): wraps the `CameraScanner` component that already existed for badge login/catalog lookup/location lookup, plus an explicit "Confirm" button. `move-client.tsx`'s three scan steps (`scan-from`, `scan-sku`, `scan-to`) now use it in place of a locally-defined `StepPrompt`.
* **`where-is-it-client.tsx`**: added a camera button next to its existing search-submit button, feeding the decoded text into the same `runSearch` path as typing + Enter.

The same `ScanPrompt` component was also applied to Sprint 7's Receive and Putaway flows — see that sprint's doc.
