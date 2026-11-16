# Python

## Conventions

- Type hints on public functions. `from __future__ import annotations` at the
  top so forward references cost nothing.
- `pathlib.Path`, not string paths. `Path.read_text(encoding="utf-8")`, always
  with the encoding — the default is the platform's and differs on Windows.
- f-strings for formatting; `%` and `.format` only where a logger requires it.
- Dataclasses for records. `frozen=True` unless mutation is the point.
- Context managers for anything with a lifetime.

## Failure modes to check

- **Mutable default arguments.** `def f(x=[])` shares one list across calls.
- **Late binding in closures.** A lambda in a loop capturing the loop variable
  sees its final value.
- **Bare `except:`** swallows `KeyboardInterrupt` and `SystemExit`. Catch the
  exception you can handle.
- **`except Exception: pass`** discards the cause. At minimum log it.
- **Locale-dependent decoding.** `subprocess.run(text=True)` decodes with the
  platform encoding; pass `encoding="utf-8", errors="replace"` when the output
  might not be ASCII.
- **Comparing with `==` to `None`, `True`, `False`.** Use `is`.
- **`os.path` and `pathlib` mixed** in one module.

## Testing

`pytest`. One behaviour per test. `tmp_path` over manual temp directories.
`monkeypatch` over global mutation. Parametrize instead of copying a test five
times with different literals.

## Do not

- Add a dependency for something the standard library does.
- Catch an exception to convert it into a return code, losing the traceback.
