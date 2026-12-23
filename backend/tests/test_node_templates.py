"""Node templates and new files: where they go, and never replacing a file (#236, #237)."""

import asyncio
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1.endpoints import compiler, editor, templates
from app.core.security import get_current_user
from app.db.session import get_db
from app.services.node_service import NodeService


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "proj"
    for folder in ("nodes", "templates/nodes", "templates/compiler/markdown", "templates/compiler/pdf"):
        (root / folder).mkdir(parents=True)
    return SimpleNamespace(id="p1", user_id="u1", git_config={"type": "local", "path": str(root)})


@pytest.fixture
def client(monkeypatch, project):
    async def owned(db, project_id, u):
        return project

    class Db:
        async def execute(self, _query):
            return SimpleNamespace(scalar_one_or_none=lambda: project)

    async def db():
        yield Db()

    monkeypatch.setattr(editor, "get_owned_project", owned)
    app = FastAPI()
    app.include_router(editor.router, prefix="/editor")
    app.include_router(templates.router, prefix="/templates")
    app.include_router(compiler.router, prefix="/compiler")
    app.dependency_overrides[get_db] = db
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="u1", provider="email")
    return TestClient(app)


def _file(project, rel):
    from pathlib import Path

    return Path(project.git_config["path"]) / rel


def test_lists_templates_in_nodes_folder_first(project):
    _file(project, "templates/nodes/Basic.md").write_text("---\ntitle: New\n---\nBody\n", encoding="utf-8")
    _file(project, "templates/Basic.md").write_text("---\ntitle: Old\n---\nBody\n", encoding="utf-8")
    _file(project, "templates/Legacy.md").write_text("---\ntitle: Legacy\n---\nBody\n", encoding="utf-8")
    _file(project, "templates/nodes/Plain.md").write_text("No details\n", encoding="utf-8")
    found = asyncio.run(NodeService(project).list_templates())
    assert [(t["path"], t["metadata"]["title"]) for t in found] == [
        ("templates/nodes/Basic.md", "New"),
        ("templates/nodes/Plain.md", "Plain"),
        ("templates/Legacy.md", "Legacy"),
    ]


@pytest.mark.parametrize("template_name", ["Basic", "nodes/Basic"])
def test_creates_page_in_the_chosen_folder(client, project, template_name):
    _file(project, "templates/nodes/Basic.md").write_text(
        "---\ntitle: Basic\nchapter: 3\n---\n# {title}\n{description}\n", encoding="utf-8"
    )
    body = {"template_name": template_name, "node_name": "One", "parent_path": "nodes/part"}
    res = client.post("/templates/p1/nodes/from-template", json=body)
    assert res.status_code == 200, res.text
    assert res.json()["path"] == "nodes/part/One.md"
    assert res.json()["metadata"]["chapter"] == 3
    assert "# One" in _file(project, "nodes/part/One.md").read_text(encoding="utf-8")


def test_page_from_template_does_not_replace_a_file(client, project):
    _file(project, "templates/nodes/Basic.md").write_text("Body\n", encoding="utf-8")
    _file(project, "nodes/One.md").write_text("keep", encoding="utf-8")
    body = {"template_name": "Basic", "node_name": "One", "parent_path": "nodes"}
    res = client.post("/templates/p1/nodes/from-template", json=body)
    assert res.status_code == 409
    assert _file(project, "nodes/One.md").read_text(encoding="utf-8") == "keep"


def test_template_name_cannot_leave_the_project(client, project):
    _file(project, "../secret.md").write_text("secret", encoding="utf-8")
    body = {"template_name": "../../../secret", "node_name": "One", "parent_path": "nodes"}
    assert client.post("/templates/p1/nodes/from-template", json=body).status_code == 400


def test_new_file_does_not_replace_a_file(client, project):
    new = {"path": "docs/notes.md", "content": "", "raw": True}
    assert client.post("/editor/p1/files", json=new).status_code == 200
    _file(project, "docs/notes.md").write_text("keep", encoding="utf-8")
    res = client.post("/editor/p1/files", json=new)
    assert res.status_code == 409
    assert res.json()["detail"] == "A file with that name already exists"
    assert _file(project, "docs/notes.md").read_text(encoding="utf-8") == "keep"


def test_compiler_template_content_includes_the_resolved_text(client, project):
    _file(project, "templates/compiler/markdown/simple.md").write_text("# $title$\n", encoding="utf-8")
    include = "{% include_relative ../markdown/simple.md %}\n"
    _file(project, "templates/compiler/pdf/simple.md").write_text(include, encoding="utf-8")
    data = client.get("/compiler/p1/templates/pdf/simple.md").json()
    assert data["content"] == include
    assert "# $title$" in data["resolved_content"]
    assert "include_relative" not in data["resolved_content"]
