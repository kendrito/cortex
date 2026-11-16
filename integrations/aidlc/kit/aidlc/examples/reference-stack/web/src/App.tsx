// Renders against the contract, not against the backend.
//
// Three states, because they mean three different things to the person
// reading the screen: the item, an explicit empty, and an explicit error.
// Collapsing empty into error (or either into a spinner that never ends) is
// the frontend equivalent of swallowing an exception.

type Item = { id: number; name: string; quantity: number };
type Result = { status: "ok"; item: Item } | { status: "empty" } | { status: "error"; message: string };

export function ItemView({ result }: { result: Result }) {
  if (result.status === "error") {
    return <p role="alert">Could not load this item: {result.message}</p>;
  }
  if (result.status === "empty") {
    return <p>No item with that id.</p>;
  }
  return (
    <dl>
      <dt>Name</dt>
      <dd>{result.item.name}</dd>
      <dt>Quantity</dt>
      <dd>{result.item.quantity}</dd>
    </dl>
  );
}
