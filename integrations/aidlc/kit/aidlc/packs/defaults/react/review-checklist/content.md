# React review checklist

- Effect dependency arrays: complete, and no object or array literal recreated
  every render.
- Cleanup returned from every effect that subscribes, times, or fetches.
- Keys stable across reorders.
- No unsanitized HTML injection.
- Loading, empty, and error states rendered — not just the success case.
- Accessible names on interactive elements; focus order sensible.
- `any` and `as` justified where present.
- No secret or internal endpoint baked into client code.
