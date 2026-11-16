# Contract: item lookup

Both sides code against this. Neither codes against the other.

## Storage

`items(id INTEGER PRIMARY KEY, name TEXT NOT NULL, quantity INTEGER NOT NULL)`

`quantity` is non-negative. The constraint lives in the database, because it is
the only place that survives a second writer.

## API

`get_item(item_id: int) -> dict | None`

| Case | Result |
|------|--------|
| The item exists | `{"id": int, "name": str, "quantity": int}` |
| The item does not exist | `None` |
| `item_id` is not a positive integer | `ValueError` |

Returning `None` for "absent" and raising for "malformed" is the distinction
the client depends on: one is an expected outcome, the other is a bug upstream.

## Client

Renders the item's name and quantity when present, an explicit empty state when
absent, and an error state when the lookup raised. The empty and error states
are different because they mean different things to the person reading them.
