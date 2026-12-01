"""Tabbed tables (#188): clickable tabs in the Editor's preview and HTML exports,
one tab after another under a bold title in every other format."""

import asyncio
import re
import shutil

import pytest

from app.api.v1.endpoints.preview import PreviewRequest, preview_markdown
from app.services.template_service import TemplateService

needs_pandoc = pytest.mark.skipif(shutil.which("pandoc") is None, reason="pandoc not installed")

DOC = (
    "::: tabs\n"
    "Pick a list.\n\n"
    "## Cast & crew\n\n"
    "| Name | Role |\n|---|---|\n| Ada | Hero |\n| Bram | Rival |\n\n"
    "### Notes\n\nShe sails.\n\n"
    "## Places\n\n"
    "| Place |\n|---|\n| Harbour |\n\n"
    "::: hidden\nSecret plan.\n:::\n"
    ":::\n\n"
    "::: {.panel-tabset}\n"
    "# One\n\nFirst.\n\n"
    "# Two\n\nSecond.\n"
    ":::\n"
)


def _preview(md: str) -> str:
    return asyncio.run(preview_markdown(PreviewRequest(markdown_text=md))).body.decode("utf-8")


def _compile(tmp_path, fmt: str, md: str = DOC) -> str:
    out = tmp_path / f"out.{'md' if fmt == 'markdown' else fmt}"
    ok, msg = TemplateService(str(tmp_path)).convert_with_pandoc(md, fmt, str(out), str(tmp_path), {})
    assert ok, msg
    return out.read_text(encoding="utf-8")


def _radios(html: str):
    return re.findall(r'<input type="radio" class="vw-tab-radio" name="([^"]+)" id="([^"]+)"( checked)?>', html)


@needs_pandoc
def test_preview_shows_tabs():
    html = _preview(DOC)
    assert html.count('<div class="vw-tabs">') == 2
    radios = _radios(html)
    assert [(n, c) for n, _, c in radios] == [
        ("vw-tabs-1", " checked"), ("vw-tabs-1", ""), ("vw-tabs-2", " checked"), ("vw-tabs-2", ""),
    ]
    assert '<label for="vw-tabs-1-1">Cast &amp; crew</label>' in html
    assert '<label for="vw-tabs-1-2">Places</label>' in html
    # One panel per tab; each table sits in its own panel and still folds (#187)
    assert html.count('<div class="vw-tab-panel">') == 4
    assert "<summary>Table (2 rows)</summary>" in html
    # Deeper headings stay inside their tab; text before the first heading stays above the tabs
    assert re.search(r'<h3[^>]*>Notes</h3>', html)
    assert html.index("Pick a list.") < html.index('<div class="vw-tabs">')
    # Tab headings become labels, not headings
    assert not re.search(r"<h2[^>]*>Places</h2>", html)
    # The switching CSS is in the preview
    assert ".markdown-preview .vw-tabs > input.vw-tab-radio:nth-of-type(2):checked" in html


@needs_pandoc
def test_block_without_headings_is_left_alone():
    html = _preview("::: tabs\nJust text.\n:::\n")
    assert not _radios(html)
    assert '<div class="tabs">' in html
    assert "Just text." in html


@needs_pandoc
def test_html_export_has_working_tabs(tmp_path):
    html = _compile(tmp_path, "html")
    assert html.count('<div class="vw-tabs">') == 2
    assert len(_radios(html)) == 4
    assert ".vw-tabs > input.vw-tab-radio:nth-of-type(1):checked ~ .vw-tab-panel:nth-of-type(1)" in html
    assert "Secret plan" not in html
    assert "<details" not in html


@needs_pandoc
def test_other_formats_show_tabs_in_turn_with_bold_titles(tmp_path):
    md = _compile(tmp_path, "markdown")
    assert "vw-tab" not in md
    assert "Secret plan" not in md
    for title in ("**Cast & crew**", "**Places**", "**One**", "**Two**"):
        assert title in md
    assert md.index("**Cast & crew**") < md.index("Ada") < md.index("**Places**") < md.index("Harbour")
    assert "### Notes" in md
    assert "## Places" not in md and "# One" not in md


@needs_pandoc
def test_docx_export_has_no_tab_markup(tmp_path):
    import zipfile

    out = tmp_path / "out.docx"
    ok, msg = TemplateService(str(tmp_path)).convert_with_pandoc(DOC, "docx", str(out), str(tmp_path), {})
    assert ok, msg
    xml = zipfile.ZipFile(out).read("word/document.xml").decode("utf-8")
    assert "vw-tab" not in xml
    assert "Places" in xml and "Harbour" in xml
