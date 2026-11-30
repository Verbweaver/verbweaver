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
