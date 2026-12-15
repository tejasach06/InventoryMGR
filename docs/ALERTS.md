# Alerts

Alerts are **synchronous SQL predicates** evaluated on read (dashboard load),
not a background job or event system — no alert history/ack state is
persisted.

## Scope

- Alerts operate on VM inventory rows only (see `backend-rust/src/api/auxiliary/reporting.rs`
  for `dashboard` and `backend-rust/src/api/inventory_alerts.rs` for shared alert
  predicates).
- `INVENTORY` in `backend-rust/src/api/inventory_alerts.rs` filters out VMs
  tagged `template` or `backup` **case-insensitively** via `jsonb_path_exists`
  before predicates run — tagged VMs never surface an alert regardless of
  their other field values.

## Adding a new alert predicate

1. Express the condition as a synchronous SQL predicate over `vms` (and related
   tables) in `backend-rust/src/api/inventory_alerts.rs` and
   `backend-rust/src/api/auxiliary/reporting.rs` (and wire any matching VM list
   filter in `backend-rust/src/api/inventory/filters.rs`), not an in-memory
   post-filter over loaded rows — keep it push-down-able.
2. Apply the `INVENTORY` tag exclusion the same way existing predicates do.
3. Surface the count/list via the dashboard aggregation endpoint
   (`/api/dashboard`); the frontend renders it via `frontend/src/routes/DashboardPage.tsx`.
4. Add a backend test covering: a VM that should trigger the alert, a VM that
   shouldn't, and a VM excluded solely by tag.

## Current predicate categories

Predicates are evaluated per VM record (`shutdown_stale`, `decommission_overdue`,
`missing_ip`, `duplicate_ip`) against fields such as `status`, `decommission_date`,
`vm_networks`, and `audit_log`.
Consult `backend-rust/src/api/inventory/resource.rs` (`validate` / `choices`)
for the authoritative `status`, `environment`, and `criticality` enum values a
predicate can branch on.
