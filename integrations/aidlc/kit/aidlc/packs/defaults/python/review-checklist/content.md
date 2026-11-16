# Python review checklist

- Mutable defaults, late-binding closures, bare excepts.
- Encoding: every `read_text` / `write_text` / `subprocess` capture pins UTF-8.
- Resource lifetimes: files, sockets, and subprocesses closed on the failure
  path, not only the success path.
- Exceptions: raised with context (`raise X from exc`), caught narrowly.
- Type hints present and honest — an annotation that lies is worse than none.
- `__eq__` without `__hash__` on something used in a set or dict key.
- Generators consumed twice.
- Anything imported for a side effect.
