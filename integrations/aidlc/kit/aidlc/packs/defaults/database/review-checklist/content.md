# Database review checklist

- Every migration reversible in effect, or explicitly split into steps that are.
- Locking: does this take an exclusive lock on a large table during a deploy?
- Backfill batched, resumable, idempotent.
- Constraints added where the invariant actually lives.
- Indexes justified by a query, and the plan checked.
- Queries parameterized; no interpolation.
- N+1 introduced by a new relation traversal.
- An operational note exists for anything schema-changing.
- Data loss: does any step drop a column or table before every reader has moved?
