"""Atomic file writes — the one way the kit replaces a file (Task 109).

A plain `write_text` truncates the file first and writes second, so a crash,
a full disk, or a kill in between leaves a half-written configuration,
review record, ledger marker, or manifest — and the next command reads it as
truth. Every whole-file write in the kit goes through here instead: the new
content is written to a temporary file in the same directory, flushed to
disk, and moved over the target with `os.replace`, which is atomic on the
same filesystem on POSIX and Windows. A reader sees the old file or the new
one, never a mixture.

Appends to a log (the prompt-log index, `.gitignore` lines) stay appends:
an append never destroys what was there, which is the property that matters
for a log.

Verifies: REQ-AIDLC-038
"""

from __future__ import annotations

import contextlib
import os
import stat
import tempfile
import time
from pathlib import Path

# Windows refuses to replace a file another process holds open without
# FILE_SHARE_DELETE (an editor, a virus scanner, a concurrent reader).
# Those holds are brief; retry a few times before giving up.
_REPLACE_ATTEMPTS = 6
_REPLACE_BACKOFF_S = 0.05


def _replace(src: str, dst: Path) -> None:
    for attempt in range(_REPLACE_ATTEMPTS):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if attempt == _REPLACE_ATTEMPTS - 1:
                raise
            time.sleep(_REPLACE_BACKOFF_S * (attempt + 1))


def _read_umask() -> int:
    """The process umask. Reading it means setting it, so this runs once, at
    import, before any worker thread exists; never call it again later."""
    umask = os.umask(0)
    os.umask(umask)
    return umask


_UMASK = _read_umask()


def _default_mode() -> int:
    """What `open()` would give a new file: 0o666 less the umask."""
    return 0o666 & ~_UMASK


def atomic_write_bytes(path: Path | str, data: bytes) -> None:
    """Replace `path` with `data` atomically.

    An existing file keeps its permission bits; a new one gets what `open()`
    would have given it (0o666 less the umask), not `mkstemp`'s owner-only
    0o600. A symlink is written through: its target is replaced and the link
    stays a link (a `CLAUDE.md -> AGENTS.md` setup keeps both in step).
    """
    target = Path(path)
    if target.is_symlink():
        target = Path(os.path.realpath(target))
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        mode: int = stat.S_IMODE(os.stat(target).st_mode)
    except FileNotFoundError:
        mode = _default_mode()
    fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.",
                               suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp, mode)
        _replace(tmp, target)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


def atomic_write_text(path: Path | str, text: str, *, encoding: str = "utf-8",
                      newline: str | None = None) -> None:
    """Replace `path` with `text` atomically.

    `encoding` and `newline` mean exactly what they mean to `Path.write_text`:
    `newline=None` translates `\\n` to the platform's line separator, and
    `newline="\\n"` writes it as is.
    """
    if newline is None:
        text = text.replace("\n", os.linesep)
    elif newline not in ("", "\n"):
        text = text.replace("\n", newline)
    atomic_write_bytes(path, text.encode(encoding))


__all__ = ["atomic_write_bytes", "atomic_write_text"]
