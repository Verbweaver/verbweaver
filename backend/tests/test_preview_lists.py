"""Lists keep their numbers and bullets in the preview, whatever the app's own CSS resets (#234)."""

import asyncio
import re
import shutil

import pytest

from app.api.v1.endpoints.preview import PreviewRequest, preview_markdown

needs_pandoc = pytest.mark.skipif(shutil.which("pandoc") is None, reason="pandoc not installed")


def _preview(md: str) -> str:
    return asyncio.run(preview_markdown(PreviewRequest(markdown_text=md))).body.decode("utf-8")


@needs_pandoc
@pytest.mark.parametrize(
    "md, list_type, start",
    [
        ("1. one\n2. two\n", "1", None),
        ("5. five\n6. six\n", "1", "5"),
        ("a) one\nb) two\n", "a", None),
        ("A)  one\nB)  two\n", "A", None),
        ("iii. three\niv. four\n", "i", "3"),
        ("I)  one\nII)  two\n", "I", None),
    ],
)
def test_preview_keeps_list_numbering_style_and_start(md, list_type, start):
    tag = re.search(r"<ol\b[^>]*>", _preview(md))
    assert tag, "not converted to a numbered list"
    assert f'type="{list_type}"' in tag.group(0)
    found = re.search(r'start="(\d+)"', tag.group(0))
    assert (found.group(1) if found else None) == start


@needs_pandoc
def test_preview_css_restores_list_markers():
    # How these rules work out in the app is checked in tests/e2e/viewer.spec.mjs
    html = _preview("1. one\n")
    assert ".markdown-preview ol { list-style-type: revert-layer; }" in html
    assert ".markdown-preview ul { list-style-type: disc; }" in html
    assert ".markdown-preview ul.task-list { list-style-type: none; }" in html
