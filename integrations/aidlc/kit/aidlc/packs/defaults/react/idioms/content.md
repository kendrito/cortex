# React / TypeScript

## Conventions

- Function components with hooks. No class components in new code.
- Props typed explicitly; avoid `any` and unchecked `as`.
- Derive state rather than duplicating it. Two sources of the same truth
  diverge.
- Keys from stable identity, never an array index, wherever the list can
  reorder.
- Colocate a component with its test and its styles.

## Failure modes to check

- **Missing or over-broad `useEffect` dependencies.** Missing causes stale
  closures; over-broad causes render loops.
- **State updated from a stale value.** Use the updater form when the next
  value depends on the previous one.
- **Effects that set state after unmount.** Abort or guard.
- **`dangerouslySetInnerHTML`** with anything not sanitized at the boundary.
- **Keys that change every render**, discarding component state silently.
- **Async work in an event handler with no error path**, so a rejection
  vanishes.
- Layout thrash: reading a layout property in a loop that also writes one.

## Accessibility

Semantic elements over `div` with a click handler. Every input labelled. Focus
visible and managed across route changes. Keyboard reachable before it is
pretty.

## Testing

Testing Library, querying by role and accessible name rather than test ids
where possible — a test that queries by role fails when the markup stops being
accessible, which is the point.

## Do not

- Reach for a state library before local state is genuinely insufficient.
- Test implementation details: a test asserting a hook's internals breaks on
  every refactor and catches nothing.
