"""Operating-system mechanisms the Codex executor stands on (Task 103).

ADR-007 decisions 3 and 5 need four things from the OS that Python's
standard library does not offer on Windows. They live here, behind small
functions, so the policy that uses them (`codex_guard`, `codex`) stays
readable and a test can replace them:

- **Private directories.** A protected DACL that grants the operator,
  SYSTEM, and Administrators only. Everything under `%APPDATA%` inherits
  `CodexSandboxUsers:(RX)` from a grant Codex's own sandbox setup makes on
  the profile's `AppData` (Task 103's probe), so a per-attempt `CODEX_HOME`
  made with a plain `mkdir` is readable by every sandboxed command. A
  private directory is not. A directory on the path to a worktree also
  grants the sandbox group traverse-only rights (`(X,RA)`, not inherited):
  without them the sandbox cannot enter the worktree, and with them it can
  neither list the directory nor read a sibling.
- **Deny entries.** `icacls /deny` for the sandbox group, recursive on a
  directory, plus the matching check and removal.
- **Process identity.** A pid and its creation time, so a reused pid is
  never mistaken for the process that was recorded.
- **A kill-on-close job object.** Every `codex exec` the runner starts is
  put in one, created suspended so no child escapes before it is assigned.
  When the runner process ends, for any reason, Windows closes the job's
  last handle and kills every process in it.

Every check here reads the security descriptor back (as SDDL, which names
accounts by SID, so it does not depend on the system's language) instead
of trusting that a command it ran did what it said.

Design: docs/architecture/ADR-007-codex-executor-enforcement.md (decisions
3 and 5), docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.10

Verifies: REQ-AIDLC-015, REQ-AIDLC-019, REQ-AIDLC-023
"""

from __future__ import annotations

import os
import re
import stat
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, ClassVar

WINDOWS = sys.platform == "win32"

# The elevated sandbox's accounts (CodexSandboxOffline, CodexSandboxOnline)
# are members of this group; Codex grants it Modify on each writable root
# (`sandbox_windows.writable_root_acl_granted`, which the probe derives
# from this name in the worktree's ACL).
SANDBOX_GROUP = "CodexSandboxUsers"

SYSTEM_SID = "S-1-5-18"
ADMINISTRATORS_SID = "S-1-5-32-544"
# SDDL writes well-known SIDs as two-letter aliases; expanded so every ACE
# is compared by its full SID.
_WELL_KNOWN = {
    "SY": SYSTEM_SID, "BA": ADMINISTRATORS_SID, "BU": "S-1-5-32-545",
    "BG": "S-1-5-32-546", "PU": "S-1-5-32-547", "AU": "S-1-5-11", "WD": "S-1-1-0",
    "IU": "S-1-5-4", "NU": "S-1-5-2", "LS": "S-1-5-19", "NS": "S-1-5-20",
    "CO": "S-1-3-0", "CG": "S-1-3-1", "OW": "S-1-3-4", "AN": "S-1-5-7",
    "RC": "S-1-5-12", "WR": "S-1-5-33", "AC": "S-1-15-2-1",
}

# FILE_TRAVERSE | FILE_READ_ATTRIBUTES | SYNCHRONIZE: icacls `(X,RA)`.
TRAVERSE_MASK = 0x20 | 0x80 | 0x100000


class OSMechanismError(RuntimeError):
    """An OS mechanism could not be applied or verified. Always fail closed."""


# ---------------------------------------------------------------------------
# Security descriptors (Windows)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Ace:
    kind: str                  # "A" allow, "D" deny
    flags: str                 # SDDL flags: OI, CI, ID, ...
    rights: str                # SDDL rights: FA, FR, 0x1200a9, ...
    sid: str                   # a SID string (well-known aliases expanded)

    @property
    def inherited(self) -> bool:
        return "ID" in self.flags

    @property
    def inheritable(self) -> bool:
        return "OI" in self.flags or "CI" in self.flags


_ACE_RE = re.compile(r"\(([A-Z]+);([A-Z]*);([^;]*);[^;]*;[^;]*;([^)]*)\)")
_ALIAS_OF: dict[str, str] = {}   # filled below from _WELL_KNOWN
_RAW_ACE_RE = re.compile(r"\([A-Z]+;[A-Z]*;[^;]*;[^;]*;[^;]*;[^)]*\)")


def parse_dacl(sddl: str) -> tuple[bool, list[Ace]]:
    """(protected, aces) from an SDDL string's `D:` part."""
    start = sddl.find("D:")
    if start < 0:
        return False, []
    body = sddl[start + 2:]
    end = body.find("S:")
    if end >= 0:
        body = body[:end]
    head = body.split("(", 1)[0]
    aces = [Ace(kind, flags, rights, _expand_sid(sid))
            for kind, flags, rights, sid in _ACE_RE.findall(body)]
    return "P" in head, aces


# SDDL's two-letter access rights (the directory-service letters are how
# SDDL spells the low file bits: `WP` is FILE_TRAVERSE, `LO` is
# FILE_READ_ATTRIBUTES).
_RIGHT_LETTERS = {
    "CC": 0x1, "DC": 0x2, "LC": 0x4, "SW": 0x8, "RP": 0x10, "WP": 0x20,
    "DT": 0x40, "LO": 0x80, "CR": 0x100, "SD": 0x10000, "RC": 0x20000,
    "WD": 0x40000, "WO": 0x80000, "GA": 0x10000000, "GX": 0x20000000,
    "GW": 0x40000000, "GR": 0x80000000, "FA": 0x1F01FF, "FR": 0x120089,
    "FW": 0x120116, "FX": 0x1200A0,
}


_ALIAS_OF.update({sid: alias for alias, sid in _WELL_KNOWN.items()})


_ALIAS_CACHE: dict[str, str] = {}


def _expand_sid(sid: str) -> str:
    """A SID as a full string. SDDL abbreviates well-known and some
    machine-relative accounts to two letters (`LA` is this machine's
    built-in Administrator, which a CI runner may run as); the fixed ones
    come from the table, any other alias from Windows itself."""
    if sid in _WELL_KNOWN:
        return _WELL_KNOWN[sid]
    if len(sid) == 2 and sid.isalpha() and sid.isupper():
        if sid not in _ALIAS_CACHE:
            _ALIAS_CACHE[sid] = _resolve_alias(sid) or sid
        return _ALIAS_CACHE[sid]
    return sid


def _rights_mask(rights: str) -> int | None:
    """An ACE's access mask, from SDDL's hex or two-letter form; None when
    it is neither (never guessed)."""
    if rights.lower().startswith("0x"):
        try:
            return int(rights, 16)
        except ValueError:
            return None
    if not rights or len(rights) % 2:
        return None
    mask = 0
    for i in range(0, len(rights), 2):
        bit = _RIGHT_LETTERS.get(rights[i:i + 2])
        if bit is None:
            return None
        mask |= bit
    return mask


if sys.platform == "win32":  # pragma: no branch - the ctypes half is Windows-only
    import ctypes
    from ctypes import wintypes

    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
    _ntdll = ctypes.WinDLL("ntdll")

    _advapi32.GetNamedSecurityInfoW.argtypes = [
        wintypes.LPCWSTR, ctypes.c_int, wintypes.DWORD,
        ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_void_p)]
    _advapi32.GetNamedSecurityInfoW.restype = wintypes.DWORD
    _advapi32.ConvertSecurityDescriptorToStringSecurityDescriptorW.argtypes = [
        ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD,
        ctypes.POINTER(wintypes.LPWSTR), ctypes.POINTER(wintypes.ULONG)]
    _advapi32.ConvertSidToStringSidW.argtypes = [
        ctypes.c_void_p, ctypes.POINTER(wintypes.LPWSTR)]
    _advapi32.LookupAccountNameW.argtypes = [
        wintypes.LPCWSTR, wintypes.LPCWSTR, ctypes.c_void_p,
        ctypes.POINTER(wintypes.DWORD), wintypes.LPWSTR,
        ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(ctypes.c_int)]
    _advapi32.OpenProcessToken.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]
    _advapi32.GetTokenInformation.argtypes = [
        wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD)]
    _kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    _kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    _kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    _kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    _kernel32.OpenProcess.restype = wintypes.HANDLE
    _kernel32.GetProcessTimes.argtypes = [wintypes.HANDLE] + \
        [ctypes.POINTER(wintypes.FILETIME)] * 4
    _kernel32.GetExitCodeProcess.argtypes = [
        wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    _kernel32.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    _kernel32.CreateJobObjectW.restype = wintypes.HANDLE
    _kernel32.SetInformationJobObject.argtypes = [
        wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    _kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    _ntdll.NtResumeProcess.argtypes = [wintypes.HANDLE]
    _ntdll.NtResumeProcess.restype = ctypes.c_long
    _advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(wintypes.ULONG)]
    _advapi32.GetSecurityDescriptorDacl.argtypes = [
        ctypes.c_void_p, ctypes.POINTER(wintypes.BOOL), ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(wintypes.BOOL)]
    _advapi32.SetNamedSecurityInfoW.argtypes = [
        wintypes.LPWSTR, ctypes.c_int, wintypes.DWORD, ctypes.c_void_p, ctypes.c_void_p,
        ctypes.c_void_p, ctypes.c_void_p]
    _advapi32.SetNamedSecurityInfoW.restype = wintypes.DWORD

    _PROTECTED_DACL = 0x80000000
    _UNPROTECTED_DACL = 0x20000000

    def set_dacl(path: Path, dacl_sddl: str, *, protected: bool) -> None:
        """Replace the explicit DACL of `path` with `dacl_sddl` ("D:(...)...").
        Inherited entries are recomputed by Windows; a directory's change
        propagates to everything below it."""
        sd = ctypes.c_void_p()
        if not _advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW(
                dacl_sddl, 1, ctypes.byref(sd), None):
            raise OSMechanismError(f"invalid ACL for {path} ({ctypes.get_last_error()})")
        try:
            present, defaulted = wintypes.BOOL(), wintypes.BOOL()
            dacl = ctypes.c_void_p()
            if not _advapi32.GetSecurityDescriptorDacl(sd, ctypes.byref(present),
                                                       ctypes.byref(dacl),
                                                       ctypes.byref(defaulted)):
                raise OSMechanismError(f"no DACL for {path}")
            flags = 0x4 | (_PROTECTED_DACL if protected else _UNPROTECTED_DACL)
            err = _advapi32.SetNamedSecurityInfoW(str(path), 1, flags, None, None,
                                                  dacl, None)
            if err:
                raise OSMechanismError(f"cannot write the ACL of {path} ({err})")
        finally:
            _kernel32.LocalFree(sd)

    def _sid_string(psid: Any) -> str:
        out = wintypes.LPWSTR()
        if not _advapi32.ConvertSidToStringSidW(psid, ctypes.byref(out)):
            raise OSMechanismError(f"ConvertSidToStringSid failed "
                                   f"({ctypes.get_last_error()})")
        try:
            return str(out.value)
        finally:
            _kernel32.LocalFree(out)

    _advapi32.ConvertStringSidToSidW.argtypes = [
        wintypes.LPCWSTR, ctypes.POINTER(ctypes.c_void_p)]

    def _resolve_alias(alias: str) -> str | None:
        """An SDDL SID alias (`LA`, `LG`, ...) as a SID string, or None."""
        psid = ctypes.c_void_p()
        if not _advapi32.ConvertStringSidToSidW(alias, ctypes.byref(psid)):
            return None
        try:
            return _sid_string(psid)
        finally:
            _kernel32.LocalFree(psid)

    def sddl(path: Path) -> str:
        """The DACL of `path`, as SDDL."""
        sd = ctypes.c_void_p()
        err = _advapi32.GetNamedSecurityInfoW(
            str(path), 1, 0x4, None, None, None, None, ctypes.byref(sd))
        if err:
            raise OSMechanismError(f"cannot read the ACL of {path} ({err})")
        try:
            text = wintypes.LPWSTR()
            if not _advapi32.ConvertSecurityDescriptorToStringSecurityDescriptorW(
                    sd, 1, 0x4, ctypes.byref(text), None):
                raise OSMechanismError(f"cannot render the ACL of {path} "
                                       f"({ctypes.get_last_error()})")
            try:
                return str(text.value)
            finally:
                _kernel32.LocalFree(text)
        finally:
            _kernel32.LocalFree(sd)

    def account_sid(name: str) -> str | None:
        """The SID of a local account or group, or None if there is none."""
        size, domain_size, use = wintypes.DWORD(0), wintypes.DWORD(0), ctypes.c_int()
        _advapi32.LookupAccountNameW(None, name, None, ctypes.byref(size), None,
                                     ctypes.byref(domain_size), ctypes.byref(use))
        if not size.value:
            return None
        sid = ctypes.create_string_buffer(size.value)
        domain = ctypes.create_unicode_buffer(domain_size.value or 1)
        if not _advapi32.LookupAccountNameW(None, name, sid, ctypes.byref(size),
                                            domain, ctypes.byref(domain_size),
                                            ctypes.byref(use)):
            return None
        return _sid_string(sid)

    def current_user_sid() -> str:
        token = wintypes.HANDLE()
        if not _advapi32.OpenProcessToken(_kernel32.GetCurrentProcess(), 0x8,
                                          ctypes.byref(token)):
            raise OSMechanismError("OpenProcessToken failed")
        try:
            size = wintypes.DWORD(0)
            _advapi32.GetTokenInformation(token, 1, None, 0, ctypes.byref(size))
            buf = ctypes.create_string_buffer(size.value)
            if not _advapi32.GetTokenInformation(token, 1, buf, size,
                                                 ctypes.byref(size)):
                raise OSMechanismError("GetTokenInformation failed")
            psid = ctypes.cast(buf, ctypes.POINTER(ctypes.c_void_p))[0]
            return _sid_string(psid)
        finally:
            _kernel32.CloseHandle(token)

    _PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    _STILL_ACTIVE = 259

    def process_created(pid: int) -> int | None:
        """The creation time of a *running* process, or None."""
        handle = _kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not handle:
            return None
        try:
            code = wintypes.DWORD()
            if not _kernel32.GetExitCodeProcess(handle, ctypes.byref(code)) \
                    or code.value != _STILL_ACTIVE:
                return None
            times = [wintypes.FILETIME() for _ in range(4)]
            if not _kernel32.GetProcessTimes(handle, *[ctypes.byref(t) for t in times]):
                return None
            return (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
        finally:
            _kernel32.CloseHandle(handle)

    class _IoCounters(ctypes.Structure):
        _fields_: ClassVar[list[tuple[str, Any]]] = [(n, ctypes.c_ulonglong) for n in (
            "ReadOperationCount", "WriteOperationCount", "OtherOperationCount",
            "ReadTransferCount", "WriteTransferCount", "OtherTransferCount")]

    class _BasicLimits(ctypes.Structure):
        _fields_: ClassVar[list[tuple[str, Any]]] = [("PerProcessUserTimeLimit"
                     , ctypes.c_int64),
                    ("PerJobUserTimeLimit", ctypes.c_int64),
                    ("LimitFlags", wintypes.DWORD),
                    ("MinimumWorkingSetSize", ctypes.c_size_t),
                    ("MaximumWorkingSetSize", ctypes.c_size_t),
                    ("ActiveProcessLimit", wintypes.DWORD),
                    ("Affinity", ctypes.c_size_t),
                    ("PriorityClass", wintypes.DWORD),
                    ("SchedulingClass", wintypes.DWORD)]

    class _ExtendedLimits(ctypes.Structure):
        _fields_: ClassVar[list[tuple[str, Any]]] = [("BasicLimitInformation"
                     , _BasicLimits),
                    ("IoInfo", _IoCounters),
                    ("ProcessMemoryLimit", ctypes.c_size_t),
                    ("JobMemoryLimit", ctypes.c_size_t),
                    ("PeakProcessMemoryUsed", ctypes.c_size_t),
                    ("PeakJobMemoryUsed", ctypes.c_size_t)]

    _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
    _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
    CREATE_SUSPENDED = 0x4

else:
    CREATE_SUSPENDED = 0

    def sddl(path: Path) -> str:
        raise OSMechanismError("security descriptors are a Windows mechanism")

    def _resolve_alias(alias: str) -> str | None:
        return None

    def set_dacl(path: Path, dacl_sddl: str, *, protected: bool) -> None:
        raise OSMechanismError("security descriptors are a Windows mechanism")

    def account_sid(name: str) -> str | None:
        return None

    def current_user_sid() -> str:
        return str(os.getuid())

    def process_created(pid: int) -> int | None:
        """The start time of a running process (Linux: clock ticks since
        boot, from /proc), 0 where the platform does not say, or None."""
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return None
        except PermissionError:
            pass
        try:
            raw = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
            return int(raw.rsplit(")", 1)[1].split()[19])
        except (OSError, ValueError, IndexError):
            return 0


# ---------------------------------------------------------------------------
# Process identity
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ProcessId:
    """A process as recorded: its pid and its creation time."""
    pid: int
    created: int

    def to_list(self) -> list[int]:
        return [self.pid, self.created]

    @classmethod
    def from_value(cls, value: Any) -> ProcessId | None:
        try:
            pid, created = value
            return cls(int(pid), int(created))
        except (TypeError, ValueError):
            return None


def identify(pid: int) -> ProcessId | None:
    """`pid` as a ProcessId, if it is running."""
    created = process_created(pid)
    return None if created is None else ProcessId(pid, created)


def alive(process: ProcessId) -> bool:
    """Whether the recorded process still runs: same pid, same creation
    time. A pid the system has reused for another process is not alive."""
    return process_created(process.pid) == process.created


def this_process() -> ProcessId:
    me = identify(os.getpid())
    if me is None:  # pragma: no cover - the running process always exists
        raise OSMechanismError("cannot identify the running process")
    return me


# ---------------------------------------------------------------------------
# Private directories and deny entries
# ---------------------------------------------------------------------------


def _icacls(*args: str) -> None:
    proc = subprocess.run(["icacls", *args], capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=120)
    if proc.returncode != 0:
        raise OSMechanismError(f"icacls {' '.join(args[:2])} failed "
                               f"({proc.returncode}): {(proc.stdout + proc.stderr).strip()[:300]}")


def sandbox_group_sid() -> str | None:
    """The sandbox group's SID, or None on a machine without it."""
    return account_sid(SANDBOX_GROUP) if sys.platform == "win32" else None


def private_dir(path: Path, *, traverse_sid: str | None = None) -> Path:
    """Create `path` (and parents) and make it private: a protected DACL
    granting the operator, SYSTEM, and Administrators only. With
    `traverse_sid`, that account also gets traverse-only rights, not
    inherited, so a sandboxed session can reach a worktree below without
    listing this directory or reading anything else in it. Verified.

    Elsewhere: mode 0700.
    """
    path.mkdir(parents=True, exist_ok=True)
    if sys.platform != "win32":
        os.chmod(path, stat.S_IRWXU)
        if stat.S_IMODE(path.stat().st_mode) & 0o077:
            raise OSMechanismError(f"{path} is not private (mode "
                                   f"{oct(stat.S_IMODE(path.stat().st_mode))})")
        return path
    user = current_user_sid()
    grants = [f"*{user}:(OI)(CI)F", f"*{SYSTEM_SID}:(OI)(CI)F",
              f"*{ADMINISTRATORS_SID}:(OI)(CI)F"]
    _icacls(str(path), "/inheritance:r", "/grant:r", *grants)
    if traverse_sid:
        _icacls(str(path), "/grant", f"*{traverse_sid}:(X,RA)")
    problem = private_problem(path, traverse_sid=traverse_sid)
    if problem:
        raise OSMechanismError(problem)
    return path


def private_problem(path: Path, *, traverse_sid: str | None = None) -> str:
    """Why `path` is not private, or "" (Windows; elsewhere, the mode)."""
    if sys.platform != "win32":
        mode = stat.S_IMODE(path.stat().st_mode)
        return f"{path} has mode {oct(mode)}" if mode & 0o077 else ""
    protected, aces = parse_dacl(sddl(path))
    if not protected:
        return f"{path} inherits its ACL; it should be protected"
    owners = {current_user_sid(), SYSTEM_SID, ADMINISTRATORS_SID}
    for ace in aces:
        if ace.sid in owners:
            continue
        if ace.kind == "D":
            continue          # a deny entry never widens access
        if traverse_sid and ace.sid == traverse_sid and not ace.inheritable:
            mask = _rights_mask(ace.rights)
            if mask is not None and not mask & ~TRAVERSE_MASK:
                continue
        return f"{path} grants {ace.sid} ({ace.rights}, {ace.flags or 'no flags'})"
    return ""


# The bits a read deny must cover: FILE_READ_DATA / FILE_LIST_DIRECTORY.
# `(R)` denies FILE_GENERIC_READ (SDDL `FR`); an entry that denies only some
# unrelated right is not a read deny.
READ_DATA = 0x1
GENERIC_READ = 0x80000000


def _is_read_deny(ace: Ace, sid: str, directory: bool) -> bool:
    if ace.kind != "D" or ace.sid != sid or ace.inherited:
        return False
    if directory and not ("OI" in ace.flags and "CI" in ace.flags):
        return False
    mask = _rights_mask(ace.rights)
    return mask is not None and bool(mask & (READ_DATA | GENERIC_READ))


def _explicit(path: Path) -> tuple[bool, str, list[str], list[Ace]]:
    """(protected, the DACL's header flags, raw ACE strings, parsed ACEs)."""
    text = sddl(path)
    protected, aces = parse_dacl(text)
    start = text.find("D:")
    body = text[start + 2:] if start >= 0 else ""
    end = body.find("S:")
    body = body if end < 0 else body[:end]
    head = body.split("(", 1)[0]
    raw = _RAW_ACE_RE.findall(body)
    if len(raw) != len(aces):
        raise OSMechanismError(f"cannot parse the ACL of {path}")
    return protected, head, raw, aces


def _explicit_entries(path: Path) -> list[str]:
    _, _, raw, aces = _explicit(path)
    return [r for r, a in zip(raw, aces, strict=True) if not a.inherited]


def _multiset_minus(a: list[str], b: list[str]) -> list[str]:
    rest = list(b)
    out = []
    for item in a:
        if item in rest:
            rest.remove(item)
        else:
            out.append(item)
    return out


def guard_entry(path: Path, sid: str) -> str:
    """The exact entry `deny_read` adds, as SDDL writes it."""
    flags = "OICI" if path.is_dir() else ""
    return f"(D;{flags};FR;;;{_ALIAS_OF.get(sid, sid)})"


def deny_read(path: Path, sid: str) -> dict[str, list[str]]:
    """Deny `sid` reads of `path` (the whole tree, for a directory). Returns
    the change: the one entry in its standard form (`guard_entry`), never a
    before/after diff, which another writer could slip an entry into.
    Raises when the entry did not appear as such (icacls merged it into an
    entry already there): the read is denied, but the guard could not later
    take out only its own part, so the install is refused."""
    entry = guard_entry(path, sid)
    before = _explicit_entries(path).count(entry)
    rights = "(OI)(CI)(R)" if path.is_dir() else "(R)"
    _icacls(str(path), "/deny", f"*{sid}:{rights}")
    if _explicit_entries(path).count(entry) != before + 1:
        raise OSMechanismError(f"the read deny on {path} did not appear as its own "
                               "entry (merged into an existing one?)")
    return {"added": [entry], "removed": []}


def has_read_deny(path: Path, sid: str) -> bool:
    """Whether `path` carries an explicit deny of *reads* for `sid`
    (inheritable, for a directory). A deny of any other right does not
    count."""
    _, aces = parse_dacl(sddl(path))
    directory = path.is_dir()
    return any(_is_read_deny(ace, sid, directory) for ace in aces)


def undo_deny(path: Path, change: dict[str, list[str]]) -> bool:
    """Reverse one `deny_read` change: remove one occurrence of each entry it
    added and restore each entry it replaced. Every other entry, one added
    later by anyone else included, is written back unchanged. In a
    protected DACL nothing is recomputed, so entries marked inherited are
    kept (as explicit); otherwise Windows recomputes them."""
    protected, head, raw, aces = _explicit(path)
    entries: list[str] = []
    for text, ace in zip(raw, aces, strict=True):
        if ace.inherited:
            if protected:
                entries.append(_strip_inherited(text))
            continue
        entries.append(text)
    removed = False
    for added in change.get("added") or []:
        if added in entries:
            entries.remove(added)
            removed = True
    restored = [e for e in change.get("removed") or [] if e not in entries]
    if not removed and not restored:
        return False
    flags = "".join(f for f in ("P", "AI", "AR") if f in head and (f != "P" or protected))
    set_dacl(path, f"D:{flags}" + "".join(restored + entries), protected=protected)
    return True


def _strip_inherited(ace: str) -> str:
    """An inherited entry's text, with the ID flag removed."""
    kind, flags, rest = ace[1:-1].split(";", 2)
    kept = "".join(flags[i:i + 2] for i in range(0, len(flags), 2) if flags[i:i + 2] != "ID")
    return f"({kind};{kept};{rest})"


# Kept for callers that own every deny entry of `sid` on a path.
def remove_denies(path: Path, sid: str) -> None:
    """Remove every deny entry `sid` has on `path`."""
    _icacls(str(path), "/remove:d", f"*{sid}")


# ---------------------------------------------------------------------------
# A kill-on-close job object
# ---------------------------------------------------------------------------


class Job:
    """Every `codex exec` of one runner, bound to that runner's life.

    **Windows:** one kill-on-close job object. `popen_kwargs()` adds
    `CREATE_SUSPENDED`; `adopt(process)` assigns the suspended process to
    the job and only then resumes it, so no child it starts is ever outside
    the job. When the runner process ends, Windows closes the job's last
    handle and kills everything in it.

    **POSIX:** `wrap(argv)` runs the command under a small supervisor
    (`codex_supervisor.py`) that leads its own session. It kills that whole
    process group when its parent, the runner, goes away (a parent-death
    signal where Linux offers one, and a watch on its parent pid
    everywhere), and when it is told to stop.

    A process that cannot be adopted is killed, and the caller fails the
    attempt closed.
    """

    def __init__(self) -> None:
        self._handle: Any = None
        if sys.platform == "win32":
            handle = _kernel32.CreateJobObjectW(None, None)
            if not handle:
                raise OSMechanismError(f"CreateJobObject failed "
                                       f"({ctypes.get_last_error()})")
            info = _ExtendedLimits()
            info.BasicLimitInformation.LimitFlags = _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if not _kernel32.SetInformationJobObject(
                    handle, _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                    ctypes.byref(info), ctypes.sizeof(info)):
                _kernel32.CloseHandle(handle)
                raise OSMechanismError(f"SetInformationJobObject failed "
                                       f"({ctypes.get_last_error()})")
            self._handle = handle

    def wrap(self, argv: list[str]) -> list[str]:
        """The command to start: `argv` itself on Windows, `argv` under the
        supervisor elsewhere."""
        if sys.platform == "win32":
            return list(argv)
        supervisor = Path(__file__).resolve().with_name("codex_supervisor.py")
        return [sys.executable, str(supervisor), str(os.getpid()), *argv]

    def popen_kwargs(self) -> dict[str, Any]:
        if sys.platform == "win32":
            return {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP | CREATE_SUSPENDED}
        return {"start_new_session": True}

    def adopt(self, process: subprocess.Popen) -> None:
        """Put a just-started (suspended) process in the job and resume it."""
        if sys.platform == "win32":
            handle = wintypes.HANDLE(int(process._handle))  # type: ignore[attr-defined]
            if not _kernel32.AssignProcessToJobObject(self._handle, handle):
                error = ctypes.get_last_error()
                process.kill()
                raise OSMechanismError(f"AssignProcessToJobObject failed ({error})")
            status = _ntdll.NtResumeProcess(handle)
            if status != 0:
                process.kill()
                raise OSMechanismError(
                    f"NtResumeProcess failed (0x{status & 0xFFFFFFFF:08x})")

    def close(self) -> None:
        """Close the job: on Windows, every process still in it is killed.
        (POSIX: each supervisor's group is killed when its attempt is.)"""
        if sys.platform == "win32" and self._handle:
            _kernel32.CloseHandle(self._handle)
            self._handle = None


__all__ = [
    "ADMINISTRATORS_SID", "SANDBOX_GROUP", "SYSTEM_SID", "TRAVERSE_MASK", "WINDOWS",
    "Ace", "Job", "OSMechanismError", "ProcessId",
    "account_sid", "alive", "current_user_sid", "deny_read", "has_read_deny",
    "identify", "parse_dacl", "private_dir", "private_problem", "process_created",
    "remove_denies", "sandbox_group_sid", "sddl", "set_dacl", "this_process",
    "undo_deny",
]
