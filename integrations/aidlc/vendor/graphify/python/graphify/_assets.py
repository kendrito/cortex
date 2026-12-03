"""Scripts for generated pages, inlined so a page never loads anything from the internet."""
from pathlib import Path


def script(name: str) -> str:
    text = (Path(__file__).resolve().parent.parent.parent / "assets" / name).read_text(encoding="utf-8")
    return "<script>" + text.replace("</script", "<\\/script") + "</script>"
