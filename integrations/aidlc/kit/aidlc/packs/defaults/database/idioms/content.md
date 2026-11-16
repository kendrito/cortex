# Database / SQL

## Schema

- Constraints in the database, not only in application code. `NOT NULL`,
  foreign keys, unique indexes, and check constraints are the only rules that
  survive a second writer.
- Explicit column lists. `SELECT *` breaks when a column is added.
- Timestamps stored in UTC with a timezone-aware type.
- Money in an exact type, never a float.
- Name indexes for what they serve, so an unused one is identifiable later.

## Migrations

- **Forward-only and reversible in effect.** A migration that cannot be rolled
  back must be split into steps that can.
- **Expand, migrate, contract** for anything a running application reads: add
  the new shape, backfill, switch reads, then drop the old — never all at once.
- Backfills batched, resumable, and safe to run twice.
- One head per branch. Two heads is a merge nobody reviewed.
- Every schema-changing migration carries an operational note: expected
  duration, lock behaviour, and how to abort.

## Queries

- Parameterized, always. String interpolation into SQL is the vulnerability,
  not a style preference.
- Read the plan before adding an index, and after.
- Watch for N+1: a query inside a loop over rows.
- Transactions scoped to the work, not held across an external call.

## Do not

- Add a `NOT NULL` column with no default to a populated table in one step.
- Rely on implicit ordering. Without `ORDER BY` there is none.
- Put business logic in a trigger where nobody will look for it.
