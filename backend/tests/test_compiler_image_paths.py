"""Compiled documents resolve image paths the same way the Editor preview does (issue #137)."""

from app.api.v1.endpoints.compiler import ContentAggregator


def _project(tmp_path):
    (tmp_path / "uploads").mkdir()
    (tmp_path / "uploads" / "map.png").write_bytes(b"png")
    (tmp_path / "nodes" / "Story").mkdir(parents=True)
    (tmp_path / "nodes" / "Story" / "local.png").write_bytes(b"png")
    return ContentAggregator(str(tmp_path))


def test_leading_slash_is_relative_to_project(tmp_path):
    agg = _project(tmp_path)
    out = agg._process_image_embeddings("![Map](/uploads/map.png)", "nodes/Story/Ch1.md", [])
    assert out == "![Map](uploads/map.png)"


def test_path_relative_to_page_folder(tmp_path):
    agg = _project(tmp_path)
    out = agg._process_image_embeddings("![L](local.png)", "nodes/Story/Ch1.md", [])
    assert out == "![L](nodes/Story/local.png)"


def test_title_is_kept(tmp_path):
    agg = _project(tmp_path)
    out = agg._process_image_embeddings('![Map](/uploads/map.png "The map")', "nodes/Story/Ch1.md", [])
    assert out == '![Map](uploads/map.png "The map")'


def test_urls_and_missing_files_are_left_alone(tmp_path):
    agg = _project(tmp_path)
    for text in (
        "![x](https://example.com/a.png)",
        "![x](//cdn.example.com/a.png)",
        "![x](/uploads/missing.png)",
        "![x](missing.png)",
    ):
        assert agg._process_image_embeddings(text, "nodes/Story/Ch1.md", []) == text


def test_paths_with_spaces(tmp_path):
    """%20 escapes and <...> both find a picture whose name has a space (#182)."""
    agg = _project(tmp_path)
    (tmp_path / "nodes" / "Story" / "my map.png").write_bytes(b"png")
    for text in ("![M](my%20map.png)", "![M](<my map.png>)"):
        assert agg._process_image_embeddings(text, "nodes/Story/Ch1.md", []) == "![M](<nodes/Story/my map.png>)"


def test_page_saved_with_byte_order_mark(tmp_path):
    """A page saved with a BOM still has its details block read, not compiled as text (#182)."""
    (tmp_path / "nodes").mkdir()
    (tmp_path / "nodes" / "bom.md").write_bytes("﻿---\ntitle: Bom Title\n---\nBody text\n".encode("utf-8"))
    (tmp_path / "templates" / "compiler" / "markdown").mkdir(parents=True)
    (tmp_path / "templates" / "compiler" / "markdown" / "t.md").write_text(
        "$for(nodes)$TITLE[$nodes.title$] $nodes.content$$endfor$\n", encoding="utf-8")
    agg = ContentAggregator(str(tmp_path))
    out = agg.aggregate_content(["nodes/bom.md"], {"format": "markdown", "includeMetadata": False}, "markdown/t.md")
    assert "TITLE[Bom Title]" in out
    assert "Body text" in out
    assert "title: Bom Title" not in out
