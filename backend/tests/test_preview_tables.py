"""Tables in the Editor's preview can be folded away; exports always show them in full (#187)."""

import asyncio
import re
import shutil

import pytest

from app.api.v1.endpoints.preview import PreviewRequest, preview_markdown
from app.services.template_service import TemplateService

needs_pandoc = pytest.mark.skipif(shutil.which("pandoc") is None, reason="pandoc not installed")

DOC = (
    "# Cast\n\n"
    "| Name | Role |\n|---|---|\n| Ada | Hero |\n| Bram | Rival |\n| Cy | Mentor |\n\n"
    "Table: Cast & roles < 5\n\n"
    "| Place |\n|---|\n| Harbour |\n"
)


def _preview(md: str) -> str:
    return asyncio.run(preview_markdown(PreviewRequest(markdown_text=md))).body.decode("utf-8")


@needs_pandoc
def test_preview_wraps_each_table_in_open_details():
    html = _preview(DOC)
    assert html.count('<details class="vw-table" open>') == 2
    assert "<summary>Table: Cast &amp; roles &lt; 5 (3 rows)</summary>" in html
    assert "<summary>Table (1 row)</summary>" in html
    # Each table sits inside its own details block
    blocks = re.findall(r'<details class="vw-table" open>(.*?)</details>', html, re.DOTALL)
    assert len(blocks) == 2
    assert all("<table" in b and "</table>" in b for b in blocks)


@needs_pandoc
def test_compiled_html_has_no_foldable_tables(tmp_path):
    out = tmp_path / "out.html"
    ok, msg = TemplateService(str(tmp_path)).convert_with_pandoc(DOC, "html", str(out), str(tmp_path), {})
    assert ok, msg
    html = out.read_text(encoding="utf-8")
    assert "<table" in html
    assert "vw-table" not in html
    assert "<details" not in html
