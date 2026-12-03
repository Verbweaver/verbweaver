"""Front matter that isn't a set of `key: value` fields is ignored, not a crash (issue #211)."""

import asyncio
import logging
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1.endpoints import editor
from app.core.security import get_current_user
from app.db.session import get_db
from app.services.node_service import NodeService

LIST_PAGE = "---\n- just\n- a list\n---\nBody\n"


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "proj"
    (root / "nodes").mkdir(parents=True)
    return SimpleNamespace(id="p1", user_id="u1", git_config={"type": "local", "path": str(root)})


def _write(project, rel, text):
    path = f"{project.git_config['path']}/{rel}"
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def _client(monkeypatch, project) -> TestClient:
    async def owned(db, project_id, u):
        return project

    async def no_db():
        yield None

    monkeypatch.setattr(editor, "get_owned_project", owned)
    app = FastAPI()
    app.include_router(editor.router, prefix="/api/v1/editor")
    app.dependency_overrides[get_db] = no_db
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="u1", provider="email")
    return TestClient(app)


@pytest.mark.parametrize(
    "text",
    [
        LIST_PAGE,
        "---\n- ab\n- cd\n---\nBody\n",  # would otherwise turn into {'a': 'b', 'c': 'd'}
        "---\nhello\n---\nBody\n",
        "---\n42\n---\nBody\n",
    ],
)
def test_non_mapping_front_matter_is_ignored(project, text):
    metadata, content = asyncio.run(NodeService(project).parse_markdown_with_frontmatter(text))
    assert metadata == {}
    assert content == text  # kept whole, like invalid YAML, so a later save can't drop it


def test_mapping_front_matter_still_parses(project):
    text = "---\ntitle: T\nposition:\n  x: '1'\n  y: 2\n---\nBody\n"
    metadata, content = asyncio.run(NodeService(project).parse_markdown_with_frontmatter(text))
    assert metadata["title"] == "T"
    assert metadata["position"] == {"x": 1.0, "y": 2}
    assert content == "Body\n"


def test_empty_front_matter_gives_no_metadata(project):
    metadata, content = asyncio.run(NodeService(project).parse_markdown_with_frontmatter("---\n\n---\nBody\n"))
    assert metadata == {}
    assert content == "Body\n"


def test_read_node_with_list_front_matter_returns_text_and_warns(project, caplog):
    _write(project, "nodes/bad.md", LIST_PAGE)
    with caplog.at_level(logging.WARNING):
        node = asyncio.run(NodeService(project).read_node("nodes/bad.md"))
    assert node["content"] == LIST_PAGE
    assert node["metadata"]["title"] == "bad"
    assert "nodes/bad.md" in caplog.text


def test_non_mapping_task_does_not_break_node_listing(project):
    _write(project, "nodes/a.md", "---\ntitle: A\ntask: done\n---\nBody\n")
    _write(project, "nodes/b.md", "---\ntitle: B\ntask:\n  status: todo\n---\nBody\n")
    nodes = {n["path"]: n for n in asyncio.run(NodeService(project).list_nodes())}
    assert nodes["nodes/a.md"]["hasTask"] is False
    assert nodes["nodes/a.md"]["taskStatus"] is None
    assert nodes["nodes/b.md"]["taskStatus"] == "todo"


def test_editor_read_of_list_front_matter_page_is_ok(monkeypatch, project):
    _write(project, "nodes/bad.md", LIST_PAGE)
    resp = _client(monkeypatch, project).get("/api/v1/editor/p1/files/nodes/bad.md")
    assert resp.status_code == 200, resp.text
    assert resp.json()["content"] == LIST_PAGE


def test_editor_read_of_unreadable_page_is_ok(monkeypatch, project):
    with open(f"{project.git_config['path']}/nodes/latin1.md", "wb") as f:
        f.write(b"caf\xe9\n")  # not UTF-8
    resp = _client(monkeypatch, project).get("/api/v1/editor/p1/files/nodes/latin1.md")
    assert resp.status_code == 200, resp.text
    assert resp.json()["content"] == ""
