"""assets/templates/default-hashes.json lists every shipped default template's current version (#201).

The desktop app uses it to tell untouched global templates from edited ones when updating them.
If this fails, run `npm run templates:hashes` from the repo root and commit the result.
"""

import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "assets" / "templates"
TEMPLATE = re.compile(r"^(nodes|compiler)/.+\.md$|^projects/README\.md$", re.IGNORECASE)


def _hash(path: Path) -> str:
    text = path.read_bytes().decode("utf-8").replace("\r\n", "\n")
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _templates() -> dict[str, Path]:
    out = {}
    for p in ROOT.rglob("*"):
        rel = p.relative_to(ROOT).as_posix()
        if p.is_file() and not any(part.startswith(".") for part in p.relative_to(ROOT).parts) and TEMPLATE.match(rel):
            out[rel] = p
    return out


def test_every_shipped_template_is_listed_with_its_current_hash():
    history = json.loads((ROOT / "default-hashes.json").read_text(encoding="utf-8"))
    templates = _templates()
    assert templates, "no templates found"
    assert sorted(history) == sorted(templates), "run `npm run templates:hashes`"
    stale = [rel for rel, p in templates.items() if _hash(p) not in history[rel]]
    assert not stale, f"run `npm run templates:hashes`; out of date: {stale}"
