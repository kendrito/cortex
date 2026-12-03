"""Assemble vendor/graphify from package files that are already on this machine. Downloads nothing.

    python -I scripts/vendor-graphify.py --wheels <folder> --assets <folder>

--wheels holds the graphifyy and networkx wheels and, per platform, the tree-sitter wheels (any layout of subfolders);
--assets holds vis-network.min.js, d3.min.js, mermaid.min.js and their licence files. The compiled wheels are copied
unchanged, so their checksums are the ones the package index publishes. Graphify's own Python is unpacked, the modules
that talk to cloud services are left out, and the edits below are applied; each must match exactly once or the script
stops, so a new Graphify version is never half-patched.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import zipfile
from pathlib import Path

PACKAGE = Path(__file__).resolve().parent.parent
TARGET = PACKAGE / "vendor" / "graphify"
SOURCES = PACKAGE / "scripts" / "graphify"
VERSION = "0.8.13"
PYTHONS = ("cp311", "cp312", "cp313", "cp314")

# Cloud AI backends, media download, GitHub pull requests, git hooks.
LEFT_OUT = {"llm.py", "transcribe.py", "prs.py", "hooks.py"}

EDITS: dict[str, list[tuple[str, str]]] = {
    "dedup.py": [
        ("from datasketch import MinHash, MinHashLSH\nfrom rapidfuzz.distance import JaroWinkler\n",
         "from graphify._similarity import JaroWinkler, MinHash, MinHashLSH\n"),
        ("    from rapidfuzz.distance import DamerauLevenshtein\n", "    from graphify._similarity import DamerauLevenshtein\n"),
    ],
    "export.py": [
        ('<script src="https://unpkg.com/vis-network/standalone/umd/vis-network.min.js"></script>', '{script("vis-network.min.js")}'),
        ("from graphify.security import sanitize_label\n", "from graphify._assets import script\nfrom graphify.security import sanitize_label\n"),
    ],
    "tree_html.py": [
        ('  <script src="https://d3js.org/d3.v7.min.js"></script>', '  {d3_script}'),
        ("    return _HTML_TEMPLATE.format(\n", '    return _HTML_TEMPLATE.format(\n        d3_script=script("d3.min.js"),\n'),
        ("from pathlib import Path\n", "from pathlib import Path\n\nfrom graphify._assets import script\n"),
    ],
    "callflow_html.py": [
        ('<script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script>', '{script("mermaid.min.js")}'),
        ("from html import escape\n", "from html import escape\n\nfrom graphify._assets import script\n"),
    ],
    "security.py": [
        ('    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 graphify/1.0"})\n',
         '    raise PermissionError("Blocked by Cortex: the bundled Graphify never connects to the internet.")\n'
         '    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 graphify/1.0"})\n'),
    ],
}

ASSETS_MODULE = '''"""Scripts for generated pages, inlined so a page never loads anything from the internet."""
from pathlib import Path


def script(name: str) -> str:
    text = (Path(__file__).resolve().parent.parent.parent / "assets" / name).read_text(encoding="utf-8")
    return "<script>" + text.replace("</script", "<\\\\/script") + "</script>"
'''

# Advice to install packages from the internet becomes a plain statement.
PIP_ADVICE = [
    (re.compile(r"(?:Run|Try): (?:pip install|pip3 install) [^\n\"]*?(?=\\n|\"|$)", re.M), "It is not part of the bundle."),
    (re.compile(r"Requires:? pip install [a-z\[\]]+\.?"), "Not part of the bundle."),
    (re.compile(r" - pip install graphifyy\[office\]"), " - not part of the bundle"),
    (re.compile(r": pip install graphifyy\[office,google\]"), ", which is not part of the bundle"),
    (re.compile(r"without an extra pip install"), "without an extra install"),
]


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def fail(message: str) -> None:
    sys.exit(f"vendor-graphify: {message}")


def licence_of(wheel: Path) -> tuple[str, str, str, bytes]:
    with zipfile.ZipFile(wheel) as archive:
        names = archive.namelist()
        metadata = archive.read(next(n for n in names if n.endswith(".dist-info/METADATA"))).decode("utf-8")
        name = re.search(r"^Name: (.+)$", metadata, re.M).group(1).strip()
        version = re.search(r"^Version: (.+)$", metadata, re.M).group(1).strip()
        found = re.search(r"^License(?:-Expression)?: (\S.*)$", metadata, re.M)
        texts = [n for n in names if ".dist-info/" in n and re.search(r"/(LICEN[CS]E|COPYING)[^/]*$", n, re.I)]
        text = archive.read(texts[0]) if texts else b""
    licence = found.group(1).strip() if found else ""
    body = text.decode("utf-8", "replace")
    if licence not in ("MIT", "Apache-2.0", "BSD-3-Clause"):
        licence = ("MIT" if "Permission is hereby granted, free of charge" in body
                   else "BSD-3-Clause" if "Neither the name" in body else "Apache-2.0" if "Apache License" in body else "")
    if not licence:
        fail(f"{wheel.name} states no licence")
    return name, version, licence, text


def platform_of(name: str) -> str | None:
    if name.endswith("-win_amd64.whl"):
        return "win-x64"
    if "manylinux" in name and "x86_64" in name:
        return "linux-x64"
    if "macosx" in name and ("arm64" in name or "universal2" in name):
        return "mac-arm64"
    return None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--wheels", type=Path, required=True)
    parser.add_argument("--assets", type=Path, required=True)
    options = parser.parse_args()
    found = {wheel.name: wheel for wheel in sorted(options.wheels.rglob("*.whl"))}
    graphify = found.get(f"graphifyy-{VERSION}-py3-none-any.whl") or fail("graphifyy wheel is missing")
    networkx = next((w for n, w in found.items() if n.startswith("networkx-")), None) or fail("networkx wheel is missing")

    shutil.rmtree(TARGET, ignore_errors=True)
    (TARGET / "python" / "graphify").mkdir(parents=True)
    (TARGET / "wheels").mkdir()
    (TARGET / "assets").mkdir()
    (TARGET / "licenses").mkdir()
    packages: dict[str, dict[str, object]] = {}

    def record(name: str, version: str, licence: str, text: bytes, source: str, digest: str) -> None:
        row = packages.setdefault(name, {"name": name, "version": version, "license": licence, "licenseFile": f"licenses/{name}.txt", "sources": []})
        if row["version"] != version:
            fail(f"{name} appears in versions {row['version']} and {version}")
        row["sources"].append({"file": source, "sha256": digest})
        path = TARGET / "licenses" / f"{name}.txt"
        if not path.exists():
            path.write_bytes(text.replace(b"\r\n", b"\n") or f"{name} {version}: {licence} (stated by its package metadata; the package carries no licence text).\n".encode())

    with zipfile.ZipFile(graphify) as archive:
        for member in archive.namelist():
            if not re.fullmatch(r"graphify/[a-z_]+\.py", member) or member.split("/")[1] in LEFT_OUT:
                continue
            text = archive.read(member).decode("utf-8").replace("\r\n", "\n")
            name = member.split("/")[1]
            for old, new in EDITS.get(name, []):
                if text.count(old) != 1:
                    fail(f"{member}: expected exactly one match of {old!r}")
                text = text.replace(old, new)
            for pattern, replacement in PIP_ADVICE:
                text = pattern.sub(replacement, text)
            (TARGET / "python" / "graphify" / name).write_text(text, encoding="utf-8", newline="\n")
    record(*licence_of(graphify), graphify.name, sha256(graphify.read_bytes()))
    (TARGET / "python" / "graphify" / "_assets.py").write_text(ASSETS_MODULE, encoding="utf-8", newline="\n")
    shutil.copyfile(SOURCES / "_similarity.py", TARGET / "python" / "graphify" / "_similarity.py")
    shutil.copyfile(SOURCES / "run.py", TARGET / "run.py")
    shutil.copyfile(networkx, TARGET / "networkx.whl")
    record(*licence_of(networkx), networkx.name, sha256(networkx.read_bytes()))

    wheels = []
    for name, wheel in found.items():
        platform = platform_of(name)
        if not name.startswith("tree_sitter") or platform is None:
            continue
        python = name.split("-")[2]
        tag = "any" if "-abi3-" in name else python
        if tag != "any" and tag not in PYTHONS:
            continue
        data = wheel.read_bytes()
        (TARGET / "wheels" / name).write_bytes(data)
        wheels.append({"path": f"wheels/{name}", "platform": platform, "python": tag, "sha256": sha256(data)})
        record(*licence_of(wheel), name, sha256(data))
    for platform in ("win-x64", "linux-x64", "mac-arm64"):
        rows = [row for row in wheels if row["platform"] == platform]
        if sorted(row["python"] for row in rows if row["python"] != "any") != list(PYTHONS) or sum(row["python"] == "any" for row in rows) != 25:
            fail(f"{platform}: wheels are missing ({len(rows)} found)")

    for name, version, licence, file, text in (
        ("vis-network", "10.1.5", "MIT", "vis-network.min.js", "LICENSE-MIT"),
        ("d3", "7.9.0", "ISC", "d3.min.js", "LICENSE-d3"),
        ("mermaid", "11.16.0", "MIT", "mermaid.min.js", "LICENSE-mermaid"),
    ):
        data = (options.assets / file).read_bytes()
        (TARGET / "assets" / file).write_bytes(data)
        record(name, version, licence, (options.assets / text).read_bytes(), file, sha256(data))

    files = {path.relative_to(TARGET).as_posix(): sha256(path.read_bytes()) for path in sorted(TARGET.rglob("*")) if path.is_file()}
    manifest = {
        "description": "Graphify and what it needs, for `aidlc graphify`. Nothing is fetched at run time. See scripts/vendor-graphify.py.",
        "packages": sorted(packages.values(), key=lambda row: str(row["name"])),
        "wheels": sorted(wheels, key=lambda row: row["path"]),
        "files": files,
    }
    (TARGET / "VENDORED.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
    (TARGET / ".gitattributes").write_text("# Checksummed files: no line-ending conversion (VENDORED.json).\n* -text\n", encoding="utf-8", newline="\n")
    print(f"vendor-graphify: {len(files)} files, {sum(p.stat().st_size for p in TARGET.rglob('*') if p.is_file()) / 1e6:.1f} MB")


main()
