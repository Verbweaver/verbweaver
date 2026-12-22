"""Registering a folder the desktop app opens must not change it (issue #235)."""

import asyncio
import os
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.api.v1.endpoints import projects
from app.core.config import settings
from app.core.security import get_current_user
from app.db.base import Base
from app.db.session import get_db

MINE = "---\ntitle: Mine\n---\n"


@pytest.fixture
def client(tmp_path, monkeypatch):
    for key, value in {
        "GIT_AUTHOR_NAME": "Sam Writer",
        "GIT_AUTHOR_EMAIL": "sam@example.com",
        "GIT_COMMITTER_NAME": "Sam Writer",
        "GIT_COMMITTER_EMAIL": "sam@example.com",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_CONFIG_NOSYSTEM": "1",
    }.items():
        monkeypatch.setenv(key, value)
    nodes = tmp_path / "global" / "templates" / "nodes"
    nodes.mkdir(parents=True)
    (nodes / "Basic.md").write_text("---\ntitle: Default\n---\n")
    monkeypatch.setattr(settings, "GLOBAL_TEMPLATES_DIR", str(tmp_path / "global"))

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'test.db'}", poolclass=NullPool)

    async def create_tables():
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

    asyncio.run(create_tables())
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def db():
        async with sessions() as session:
            yield session

    app = FastAPI()
    app.include_router(projects.router, prefix="/projects")
    app.dependency_overrides[get_db] = db
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="user-1")
    with TestClient(app) as c:
        yield c


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=cwd, check=True, capture_output=True, text=True
    ).stdout


def make_clone(tmp_path: Path) -> Path:
    repo = tmp_path / "clone"
    (repo / "templates" / "nodes").mkdir(parents=True)
    (repo / "templates" / "nodes" / "Basic.md").write_text(MINE)
    git(repo, "init", "-q", "-b", "main")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "Mine")
    return repo


def create(client, path: Path, **extra):
    body = {"name": "Novel", "git_config": {"type": "local", "path": str(path)}, **extra}
    return client.post("/projects/", json=body)


def test_registering_leaves_the_folder_alone(client, tmp_path):
    repo = make_clone(tmp_path)
    head = git(repo, "rev-parse", "HEAD")

    response = create(client, repo, initialize=False)

    assert response.status_code == 200
    assert response.json()["git_config"]["path"] == str(repo)
    assert git(repo, "rev-parse", "HEAD") == head
    assert git(repo, "status", "--porcelain") == ""
    assert (repo / "templates" / "nodes" / "Basic.md").read_text() == MINE
    assert [p["name"] for p in client.get("/projects/").json()] == ["Novel"]


def test_registering_a_missing_folder_is_refused(client, tmp_path):
    missing = tmp_path / "missing"
    assert create(client, missing, initialize=False).status_code == 400
    assert not missing.exists()
    assert client.get("/projects/").json() == []


def test_creating_still_sets_the_project_up(client, tmp_path):
    project = tmp_path / "new"
    assert create(client, project).status_code == 200
    assert git(project, "rev-list", "--count", "HEAD").strip() == "1"
    assert (project / "templates" / "nodes" / "Basic.md").is_file()
