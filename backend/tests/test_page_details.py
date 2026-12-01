"""Page details (front matter) in the Editor and Preview (issue #177)."""

import os
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.api.v1.endpoints import editor, preview
from app.api.v1.endpoints.preview import fill_frontmatter_variables
from app.core.security import get_current_user
from app.db.session import get_db
from app.services.git_service import GitService

WEB_USER = SimpleNamespace(id="u1", provider="email")


@pytest.fixture
def project(tmp_path, monkeypatch):
    root = tmp_path / "proj"
    (root / "nodes").mkdir(parents=True)

    async def no_commit(self, paths, message):
        return None

    monkeypatch.setattr(GitService, "add_and_commit", no_commit)
    return SimpleNamespace(id="p1", user_id="u1", git_config={"type": "local", "path": str(root)})


def _client(monkeypatch, project) -> TestClient:
    async def owned(db, project_id, u):
        if project_id != project.id or u.id != project.user_id:
            raise HTTPException(status_code=404, detail="Project not found")
        return project

    monkeypatch.setattr(editor, "get_owned_project", owned)

    async def no_db():
        yield None

    app = FastAPI()
    app.include_router(editor.router, prefix="/api/v1/editor")
    app.dependency_overrides[get_db] = no_db
    app.dependency_overrides[get_current_user] = lambda: WEB_USER
    return TestClient(app)


def _write(project, rel, text):
    path = os.path.join(project.git_config["path"], rel)
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(text)
    return path


PAGE = "---\nid: abc\ntitle: One\nchapter: 3\n---\nBody text\n"


# --- raw load / save ------------------------------------------------------------

def test_raw_get_returns_whole_file(monkeypatch, project):
    _write(project, "nodes/a.md", PAGE)
    res = _client(monkeypatch, project).get("/api/v1/editor/p1/files/nodes/a.md?raw=true")
    assert res.status_code == 200
    assert res.json()["content"] == PAGE


def test_raw_get_keeps_crlf(monkeypatch, project):
    text = PAGE.replace("\n", "\r\n")
    _write(project, "nodes/a.md", text)
    res = _client(monkeypatch, project).get("/api/v1/editor/p1/files/nodes/a.md?raw=true")
    assert res.json()["content"] == text


def test_raw_put_can_remove_a_field(monkeypatch, project):
    path = _write(project, "nodes/a.md", PAGE)
    new = "---\nid: abc\ntitle: One\n---\nBody text\n"
    res = _client(monkeypatch, project).put("/api/v1/editor/p1/files/nodes/a.md", json={"content": new, "raw": True})
    assert res.status_code == 200
    with open(path, encoding="utf-8", newline="") as f:
        assert f.read() == new
    assert not [n for n in os.listdir(os.path.dirname(path)) if n.endswith(".tmp")]


def test_raw_rejects_escapes_and_missing(monkeypatch, project):
    client = _client(monkeypatch, project)
    assert client.get("/api/v1/editor/p1/files/..%2Fx.md?raw=true").status_code == 400
    assert client.get("/api/v1/editor/p1/files/nodes/nope.md?raw=true").status_code == 404
    assert client.put("/api/v1/editor/p1/files/..%2Fx.md", json={"content": "x", "raw": True}).status_code == 400
    # Raw save never creates new files
    assert client.put("/api/v1/editor/p1/files/nodes/nope.md", json={"content": "x", "raw": True}).status_code == 404
    assert client.put("/api/v1/editor/p1/files/nodes/nope.md", json={"raw": True}).status_code == 400


def test_non_raw_get_still_strips_front_matter(monkeypatch, project):
    _write(project, "nodes/a.md", PAGE)
    data = _client(monkeypatch, project).get("/api/v1/editor/p1/files/nodes/a.md").json()
    assert data["content"].strip() == "Body text"
    assert data["metadata"]["chapter"] == 3


# --- preview variables ----------------------------------------------------------

def _body(md):
    return md.split("---\n", 2)[2]


def test_any_top_level_field_is_filled():
    md = "---\ntitle: One\nchapter: 3\nmood: grim\n---\nCh $chapter$, $mood$, $title$\n"
    assert _body(fill_frontmatter_variables(md)) == "Ch 3, grim, One\n"


def test_value_formatting():
    md = "---\ndone: true\nratio: 1.5\nwhen: 2024-01-02\n---\n$done$ $ratio$ $when$\n"
    assert _body(fill_frontmatter_variables(md)) == "true 1.5 2024-01-02\n"


def test_if_blocks():
    md = "---\nchapter: 3\nhidden: false\n---\n$if(chapter)$A$endif$$if(hidden)$B$endif$$if(missing)$C$endif$\n"
    assert _body(fill_frontmatter_variables(md)) == "A\n"


def test_leaves_unknown_and_nodes_syntax_alone():
    md = "---\ntitle: T\n---\n$x$ $nodes.title$ $if(nodes.title)$k$endif$\n"
    assert _body(fill_frontmatter_variables(md)) == "$x$ $nodes.title$ $if(nodes.title)$k$endif$\n"


def test_lists_read_as_comma_separated():
    md = "---\ntags: [draft, 2, true]\nnone: []\ngroups: [{a: 1}]\nnested: [[a]]\n---\n$tags$|$none$|$groups$|$nested$|$if(none)$E$endif$\n"
    assert _body(fill_frontmatter_variables(md)) == "draft, 2, true||$groups$|$nested$|\n"


def test_details_block_itself_is_unchanged():
    md = "---\ntitle: T\nnote: see $title$\n---\n$title$\n"
    out = fill_frontmatter_variables(md)
    assert out.startswith("---\ntitle: T\nnote: see $title$\n---\n")
    assert out.endswith("T\n")


def test_value_with_backslashes_is_inserted_literally():
    md = "---\npath: 'C:\\new\\1'\n---\n$path$\n"
    assert _body(fill_frontmatter_variables(md)) == "C:\\new\\1\n"


def test_no_front_matter_or_bad_yaml_is_unchanged():
    assert fill_frontmatter_variables("$a$ text") == "$a$ text"
    bad = "---\n: : :\n---\n$a$\n"
    assert fill_frontmatter_variables(bad) == bad


def test_crlf_and_bom():
    md = "\ufeff---\r\nchapter: 7\r\n---\r\nCh $chapter$\r\n"
    assert fill_frontmatter_variables(md).endswith("Ch 7\r\n")


def test_if_else_and_nesting_match_the_compiler():
    """Preview renders $else$, $ifnot$ and nested blocks like the Compiler does (#182)."""
    md = "---\ntitle: T\ndraft: true\n---\n$if(draft)$Draft$else$Final$endif$ / $if(title)$A$if(draft)$B$endif$C$endif$\n"
    assert _body(fill_frontmatter_variables(md)) == "Draft / ABC\n"
    md = "---\ndraft: false\n---\n$if(draft)$Draft$else$Final$endif$ $ifnot(draft)$NOT$endif$\n"
    assert _body(fill_frontmatter_variables(md)) == "Final NOT\n"


def test_if_blocks_work_without_simple_fields():
    md = "---\nmeta: {a: 1}\n---\n$if(meta.a)$Nested$endif$ $for(nodes)$X$endfor$\n"
    assert _body(fill_frontmatter_variables(md)) == "Nested $for(nodes)$X$endfor$\n"
