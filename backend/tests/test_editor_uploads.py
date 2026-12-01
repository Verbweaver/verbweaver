"""Image uploads, raw file access, project path guard and preview access (issue #178)."""

import asyncio
import base64
import os
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.api.v1.endpoints import editor, preview
from app.core.security import get_current_user
from app.db.session import get_db
from app.services.node_service import NodeService
from app.services.project_paths import PathOutsideProjectError, resolve_in_project

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
WEB_USER = SimpleNamespace(id="u1", provider="email")
DESKTOP_USER = SimpleNamespace(id="d1", provider="desktop")


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "proj"
    (root / "nodes").mkdir(parents=True)
    return SimpleNamespace(id="p1", user_id="u1", git_config={"type": "local", "path": str(root)})


def _client(monkeypatch, project, user=WEB_USER) -> TestClient:
    async def owned(db, project_id, u):
        if project_id != project.id or u.id != project.user_id:
            raise HTTPException(status_code=404, detail="Project not found")
        return project

    monkeypatch.setattr(editor, "get_owned_project", owned)
    monkeypatch.setattr(preview, "get_owned_project", owned)

    async def no_db():
        yield None

    app = FastAPI()
    app.include_router(editor.router, prefix="/api/v1/editor")
    app.include_router(preview.router, prefix="/api/v1")
    app.dependency_overrides[get_db] = no_db
    if user is not None:
        app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app)


# --- path guard -----------------------------------------------------------------

@pytest.mark.parametrize("rel", ["../x", "a/../../x", "/etc/passwd", "C:/Windows", "..\\x"])
def test_resolve_in_project_rejects_escapes(tmp_path, rel):
    with pytest.raises(PathOutsideProjectError):
        resolve_in_project(str(tmp_path), rel)


def test_resolve_in_project_allows_inside(tmp_path):
    assert resolve_in_project(str(tmp_path), "uploads", "a b.png") == os.path.join(str(tmp_path), "uploads", "a b.png")
    assert resolve_in_project(str(tmp_path), "nodes/../uploads") == os.path.join(str(tmp_path), "uploads")
    assert resolve_in_project(str(tmp_path), "") == str(tmp_path)


def test_node_service_rejects_paths_outside_project(project, tmp_path):
    (tmp_path / "secret.md").write_text("---\ntitle: s\n---\nsecret")
    svc = NodeService(project)
    with pytest.raises(PathOutsideProjectError):
        asyncio.run(svc.read_node("../secret.md"))
    with pytest.raises(PathOutsideProjectError):
        asyncio.run(svc.delete_node("../secret.md"))
    assert (tmp_path / "secret.md").exists()


def test_editor_file_routes_return_400_for_traversal(monkeypatch, project):
    client = _client(monkeypatch, project)
    assert client.get("/api/v1/editor/p1/files/..%2Fsecret.md").status_code == 400
    assert client.delete("/api/v1/editor/p1/files/..%2Fsecret.md").status_code == 400
    assert client.get("/api/v1/editor/p1/tree", params={"path": "../"}).status_code == 400


# --- uploads --------------------------------------------------------------------

def test_upload_saves_file_and_metadata(monkeypatch, project):
    client = _client(monkeypatch, project)
    res = client.post("/api/v1/editor/p1/uploads", files=[("files", ("map.png", PNG, "image/png"))])
    assert res.status_code == 200, res.text
    assert res.json()["files"] == [{"path": "uploads/map.png", "name": "map.png", "originalName": "map.png"}]
    root = project.git_config["path"]
    assert open(os.path.join(root, "uploads", "map.png"), "rb").read() == PNG
    meta = open(os.path.join(root, "uploads", "map.png.metadata.md"), encoding="utf-8").read()
    assert meta.startswith("---\n") and "type: file" in meta and "tracked: false" in meta and "title: map.png" in meta


def test_upload_name_clash_adds_suffix(monkeypatch, project):
    client = _client(monkeypatch, project)
    for _ in range(2):
        client.post("/api/v1/editor/p1/uploads", files=[("files", ("map.png", PNG, "image/png"))])
    res = client.post(
        "/api/v1/editor/p1/uploads",
        files=[("files", ("map.png", PNG, "image/png")), ("files", ("notes.txt", b"hi", "text/plain"))],
    )
    assert [f["path"] for f in res.json()["files"]] == ["uploads/map (2).png", "uploads/notes.txt"]


def test_upload_strips_directories_from_name(monkeypatch, project):
    client = _client(monkeypatch, project)
    res = client.post("/api/v1/editor/p1/uploads", files=[("files", ("../../evil.png", PNG, "image/png"))])
    assert res.json()["files"][0]["path"] == "uploads/evil.png"
    assert os.path.exists(os.path.join(project.git_config["path"], "uploads", "evil.png"))


def test_upload_size_cap(monkeypatch, project):
    monkeypatch.setattr(editor, "MAX_UPLOAD_BYTES", 10)
    client = _client(monkeypatch, project)
    res = client.post("/api/v1/editor/p1/uploads", files=[("files", ("big.png", b"x" * 11, "image/png"))])
    assert res.status_code == 413
    assert not os.path.exists(os.path.join(project.git_config["path"], "uploads", "big.png"))


def test_upload_other_users_project_is_404(monkeypatch, project):
    client = _client(monkeypatch, project, user=SimpleNamespace(id="other", provider="email"))
    res = client.post("/api/v1/editor/p1/uploads", files=[("files", ("map.png", PNG, "image/png"))])
    assert res.status_code == 404


# --- raw files ------------------------------------------------------------------

def test_raw_returns_bytes_with_content_type(monkeypatch, project):
    client = _client(monkeypatch, project)
    client.post("/api/v1/editor/p1/uploads", files=[("files", ("map.png", PNG, "image/png"))])
    res = client.get("/api/v1/editor/p1/raw/uploads/map.png")
    assert res.status_code == 200
    assert res.headers["content-type"] == "image/png"
    assert res.content == PNG


def test_raw_rejects_traversal_missing_and_git(monkeypatch, project, tmp_path):
    (tmp_path / "secret.txt").write_text("secret")
    os.makedirs(os.path.join(project.git_config["path"], ".git"))
    open(os.path.join(project.git_config["path"], ".git", "config"), "w").close()
    client = _client(monkeypatch, project)
    assert client.get("/api/v1/editor/p1/raw/..%2Fsecret.txt").status_code == 400
    assert client.get("/api/v1/editor/p1/raw/uploads/nope.png").status_code == 404
    assert client.get("/api/v1/editor/p1/raw/.git/config").status_code == 404


def test_raw_requires_login(monkeypatch, project):
    client = _client(monkeypatch, project, user=None)
    assert client.get("/api/v1/editor/p1/raw/uploads/map.png").status_code == 401


# --- preview --------------------------------------------------------------------

def test_preview_requires_login(monkeypatch, project):
    client = _client(monkeypatch, project, user=None)
    assert client.post("/api/v1/preview", json={"markdown_text": "hi"}).status_code == 401


def _png_project(project):
    up = os.path.join(project.git_config["path"], "uploads")
    os.makedirs(up, exist_ok=True)
    with open(os.path.join(up, "map.png"), "wb") as f:
        f.write(PNG)


def test_preview_embeds_image_by_project_id(monkeypatch, project):
    _png_project(project)
    client = _client(monkeypatch, project)
    res = client.post(
        "/api/v1/preview",
        json={"markdown_text": "![m](uploads/map.png)", "project_id": "p1", "file_path": "nodes/a.md"},
    )
    assert res.status_code == 200
    assert "data:image/png;base64" in res.text


def test_preview_ignores_project_path_for_web_users(monkeypatch, project):
    _png_project(project)
    client = _client(monkeypatch, project)
    res = client.post(
        "/api/v1/preview",
        json={"markdown_text": "![m](uploads/map.png)", "project_path": project.git_config["path"]},
    )
    assert res.status_code == 200
    assert "data:image/png;base64" not in res.text


def test_preview_honours_project_path_for_desktop(monkeypatch, project):
    _png_project(project)
    client = _client(monkeypatch, project, user=DESKTOP_USER)
    res = client.post(
        "/api/v1/preview",
        json={"markdown_text": "![m](/uploads/map.png)", "project_path": project.git_config["path"]},
    )
    assert "data:image/png;base64" in res.text


def test_preview_web_blocks_images_outside_project(monkeypatch, project, tmp_path):
    with open(tmp_path / "outside.png", "wb") as f:
        f.write(PNG)
    client = _client(monkeypatch, project)
    md = '![a](../outside.png)\n\n<img src="../outside.png">'
    res = client.post("/api/v1/preview", json={"markdown_text": md, "project_id": "p1", "file_path": "nodes/a.md"})
    assert res.status_code == 200
    assert "data:image/png;base64" not in res.text


def test_preview_other_users_project_is_404(monkeypatch, project):
    client = _client(monkeypatch, project, user=SimpleNamespace(id="other", provider="email"))
    res = client.post("/api/v1/preview", json={"markdown_text": "x", "project_id": "p1"})
    assert res.status_code == 404


def test_preview_web_allows_page_relative_image_inside_project(monkeypatch, project):
    _png_project(project)
    client = _client(monkeypatch, project)
    res = client.post(
        "/api/v1/preview",
        json={"markdown_text": "![m](../uploads/map.png)", "project_id": "p1", "file_path": "nodes/a.md"},
    )
    assert "data:image/png;base64" in res.text


def test_preview_web_handles_encoded_names(monkeypatch, project):
    up = os.path.join(project.git_config["path"], "uploads")
    os.makedirs(up, exist_ok=True)
    with open(os.path.join(up, "map (1).png"), "wb") as f:
        f.write(PNG)
    client = _client(monkeypatch, project)
    res = client.post(
        "/api/v1/preview",
        json={"markdown_text": "![m](uploads/map%20%281%29.png)", "project_id": "p1", "file_path": "nodes/a.md"},
    )
    assert "data:image/png;base64" in res.text
