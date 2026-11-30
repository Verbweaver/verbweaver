"""Help guides can mark text for one variant with <!-- only: desktop|web --> ... <!-- /only --> (#137)."""

import re
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1.endpoints import docs
from app.api.v1.endpoints.docs import _filter_doc_for_variant

DOC = """# Guide

Shared intro.

<!-- only: desktop -->
Desktop text.
<!-- /only -->

<!-- only: web -->
Web text.
<!-- /only -->

```markdown
<!-- only: desktop -->
fenced example stays
<!-- /only -->
```

Shared end.
"""


def test_web_keeps_web_blocks_and_drops_desktop_blocks():
    out = _filter_doc_for_variant(DOC, "web")
    assert "Web text." in out
    assert "Desktop text." not in out
    assert "Shared intro." in out and "Shared end." in out
    assert "<!-- only: web -->" not in out


def test_desktop_keeps_desktop_blocks_and_drops_web_blocks():
    out = _filter_doc_for_variant(DOC, "desktop")
    assert "Desktop text." in out
    assert "Web text." not in out


@pytest.mark.parametrize("variant", ["desktop", "web"])
def test_markers_inside_code_fences_are_left_alone(variant):
    out = _filter_doc_for_variant(DOC, variant)
    assert "<!-- only: desktop -->\nfenced example stays\n<!-- /only -->" in out


def test_fence_inside_hidden_block_does_not_leak():
    doc = "<!-- only: desktop -->\n```\ncode\n```\n<!-- /only -->\nafter\n"
    assert _filter_doc_for_variant(doc, "web") == "after\n"


def test_marker_case_and_spacing():
    doc = "<!--only:Desktop-->\nD\n<!--   /ONLY   -->\nafter\n"
    assert _filter_doc_for_variant(doc, "web") == "after\n"


def test_unclosed_block_runs_to_end():
    assert _filter_doc_for_variant("a\n<!-- only: desktop -->\nb\n", "web") == "a\n"


def test_served_doc_is_filtered_for_web(tmp_path, monkeypatch):
    (tmp_path / "guide.md").write_text(DOC, encoding="utf-8")
    monkeypatch.setattr(docs, "DOCS_DIR", str(tmp_path))
    app = FastAPI()
    app.include_router(docs.router, prefix="/api/v1/docs")

    body = TestClient(app).get("/api/v1/docs/guide.md").text

    assert "Web text." in body and "Desktop text." not in body


OPEN_RE = re.compile(r"^\s{0,3}<!--\s*only:\s*(\w+)\s*-->\s*$", re.IGNORECASE)
CLOSE_RE = re.compile(r"^\s{0,3}<!--\s*/only\s*-->\s*$", re.IGNORECASE)
FENCE_RE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
DOCS_DIR = Path(__file__).resolve().parents[2] / "docs"


@pytest.mark.parametrize("path", sorted(DOCS_DIR.glob("*.md")), ids=lambda p: p.name)
def test_shipped_docs_have_balanced_variant_markers(path):
    open_variant = None
    fence = None
    for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        m = FENCE_RE.match(line)
        if m:
            marker = m.group(1)
            if fence is None:
                fence = marker
            elif marker[0] == fence[0] and len(marker) >= len(fence):
                fence = None
            continue
        if fence is not None:
            continue
        o = OPEN_RE.match(line)
        if o:
            assert open_variant is None, f"{path.name}:{n}: nested 'only' block"
            assert o.group(1).lower() in ("desktop", "web"), f"{path.name}:{n}: unknown variant {o.group(1)!r}"
            open_variant = o.group(1)
        elif CLOSE_RE.match(line):
            assert open_variant is not None, f"{path.name}:{n}: '/only' without an opening marker"
            open_variant = None
    assert open_variant is None, f"{path.name}: unclosed 'only' block"
