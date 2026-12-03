"""Run the Graphify copy that ships with Cortex. Nothing is downloaded and nothing is installed.

    python run.py <graphify arguments>

The Python code is loaded from this folder. The compiled language parsers are kept packed beside it and unpacked
once, after their checksums match, into a per-user folder. Every internet connection is refused, in this process
and in the worker processes Graphify starts (they load this file again).
"""

from __future__ import annotations

import sys

_NETWORK_REASON = "Blocked by Cortex: the bundled Graphify never connects to the internet."


def _is_loopback(host: object) -> bool:
    return host is None or str(host) in ("", "localhost", "127.0.0.1", "::1")


# git subcommands Graphify uses on the local repository; anything else could reach a remote.
_LOCAL_GIT = frozenset({"rev-parse", "log", "ls-files", "status", "diff", "show", "config", "symbolic-ref", "merge-base"})


def _guard(event: str, args: tuple) -> None:
    if event in ("socket.connect", "socket.sendto", "socket.bind"):
        address = args[1] if len(args) > 1 else None
        if isinstance(address, tuple) and address and not _is_loopback(address[0]):
            raise PermissionError(_NETWORK_REASON)
    elif event in ("socket.getaddrinfo", "socket.gethostbyname"):
        if not _is_loopback(args[0].decode() if isinstance(args[0], bytes) else args[0]):
            raise PermissionError(_NETWORK_REASON)
    elif event in ("os.system", "webbrowser.open"):
        raise PermissionError(_NETWORK_REASON)
    elif event == "subprocess.Popen":
        command = args[1]
        words = command.split() if isinstance(command, str) else [str(word) for word in command or [args[0]]]
        program = str(words[0]).replace("\\", "/").rsplit("/", 1)[-1].lower().removesuffix(".exe").strip('"')
        if program == "git":
            rest = words[1:]
            while rest and rest[0] in ("-C", "-c"):
                rest = rest[2:]
            if not rest or rest[0] not in _LOCAL_GIT:
                raise PermissionError(_NETWORK_REASON)
        elif not program.startswith("python"):
            raise PermissionError(f"Blocked by Cortex: the bundled Graphify does not start {program}.")


sys.addaudithook(_guard)

import hashlib  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
import platform  # noqa: E402
import shutil  # noqa: E402
import sysconfig  # noqa: E402
import tempfile  # noqa: E402
import zipfile  # noqa: E402
from pathlib import Path  # noqa: E402

HOME = Path(__file__).resolve().parent

# Graphify commands that work from local files alone.
COMMANDS = frozenset({
    "-h", "--help", "-v", "--version", "version", "update", "cluster-only", "query", "path", "explain", "save-result",
    "tree", "export", "merge-graphs", "merge-driver", "check-update", "global", "benchmark", "cache-check",
    "merge-chunks", "merge-semantic",
})
EXPORTS = frozenset({"html", "callflow-html", "obsidian", "wiki", "graphml"})


USAGE = """Graphify, as bundled with Cortex. It reads local files only.

  update [path]               build or refresh the code graph in graphify-out/
  query "<question>"          find the parts of the graph a question is about
  path "A" "B"                shortest path between two nodes
  explain "X"                 a node and its neighbours
  cluster-only [path]         regroup an existing graph and rewrite its report
  tree                        collapsible tree page
  export html|callflow-html|obsidian|wiki|graphml
  merge-graphs <g1> <g2>      combine graphs
  global add|remove|list|path the graph across projects
  save-result, check-update, benchmark, merge-driver, version"""


class BundleError(RuntimeError):
    """The bundle cannot run here; the message is what the person reads."""


def _platform_key() -> str:
    machine = platform.machine().lower()
    if sys.platform == "win32" and machine in ("amd64", "x86_64"):
        return "win-x64"
    if sys.platform == "linux" and machine in ("amd64", "x86_64"):
        return "linux-x64"
    if sys.platform == "darwin" and machine == "arm64":
        return "mac-arm64"
    raise BundleError(f"the bundled Graphify has no parsers for {sys.platform} {machine}; supported: Windows x64, Linux x64, macOS arm64")


def _cache_root() -> Path:
    configured = os.environ.get("AIDLC_GRAPHIFY_CACHE")
    if configured:
        return Path(configured)
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "cortex" / "graphify"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Caches" / "cortex" / "graphify"
    return Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "cortex" / "graphify"


def _wheels() -> list[tuple[Path, str]]:
    manifest = json.loads((HOME / "VENDORED.json").read_text(encoding="utf-8"))
    key = _platform_key()
    tag = f"cp{sys.version_info.major}{sys.version_info.minor}"
    chosen = [(HOME / row["path"], row["sha256"]) for row in manifest["wheels"] if row["platform"] == key and row["python"] in (tag, "any")]
    if not any(row["python"] == tag and row["platform"] == key for row in manifest["wheels"]):
        offered = sorted({row["python"] for row in manifest["wheels"] if row["platform"] == key and row["python"] != "any"})
        raise BundleError(f"the bundled Graphify supports Python {', '.join(offered)}; this is {tag}")
    if sysconfig.get_config_var("Py_GIL_DISABLED"):
        raise BundleError("the bundled Graphify does not support free-threaded Python")
    return chosen


def _unpacked(wheels: list[tuple[Path, str]]) -> Path:
    """Unpack the parsers once; the folder name covers every checksum, so a changed bundle never reuses an old one."""
    name = hashlib.sha256("\n".join(digest for _, digest in wheels).encode()).hexdigest()[:24]
    target = _cache_root() / name
    if (target / ".complete").is_file():
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f"{name}-", dir=target.parent))
    try:
        for wheel, digest in wheels:
            if hashlib.sha256(wheel.read_bytes()).hexdigest() != digest:
                raise BundleError(f"{wheel.name} does not match its recorded checksum; reinstall Cortex")
            with zipfile.ZipFile(wheel) as archive:
                for member in archive.namelist():
                    if member.startswith("/") or ".." in member.split("/") or ":" in member:
                        raise BundleError(f"{wheel.name} holds an unsafe path")
                archive.extractall(staging)
        (staging / ".complete").write_text("", encoding="utf-8")
        try:
            staging.rename(target)
        except OSError:
            # Another process finished first; its copy passed the same checks.
            if not (target / ".complete").is_file():
                raise
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    return target


def prepare() -> None:
    """Put the bundle on the import path."""
    paths = [str(HOME / "python"), str(HOME / "networkx.whl"), str(_unpacked(_wheels()))]
    sys.path[:0] = [path for path in paths if path not in sys.path]


def main(arguments: list[str]) -> int:
    command = arguments[0] if arguments else "--help"
    if command in ("-h", "--help"):
        print(USAGE)
        return 0
    if command not in COMMANDS or (command == "export" and len(arguments) > 1 and arguments[1] not in EXPORTS | {"-h", "--help"}):
        print(f"graphify: '{' '.join(arguments[:2])}' is not available in Cortex. Available: {', '.join(sorted(c for c in COMMANDS if c[0] != '-'))}", file=sys.stderr)
        return 2
    try:
        prepare()
    except BundleError as error:
        print(f"graphify: {error}", file=sys.stderr)
        return 1
    if command in ("-v", "--version", "version"):
        import networkx  # noqa: F401
        import tree_sitter  # noqa: F401

        packages = json.loads((HOME / "VENDORED.json").read_text(encoding="utf-8"))["packages"]
        print("graphify " + next(row["version"] for row in packages if row["name"] == "graphifyy"))
        return 0
    os.environ.setdefault("GRAPHIFY_NO_TIPS", "1")
    sys.argv = ["graphify", *arguments]
    from graphify.__main__ import main as graphify_main

    graphify_main()
    return 0


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main(sys.argv[1:]))
elif __name__ == "__mp_main__":
    # A worker process: same import path, same guard.
    prepare()
