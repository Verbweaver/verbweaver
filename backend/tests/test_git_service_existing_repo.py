"""Creating a project in a folder that is already in a Git repository (issue #230).

A project created in a GitHub clone, or a subfolder of one, must use that repository: no nested
`git init`, no overwritten README/.gitignore, and an initial commit holding only Verbweaver's files.
"""

import asyncio
import os
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.core.config import settings
from app.services.git_service import GitService


@pytest.fixture(autouse=True)
def git_identity(monkeypatch, tmp_path):
    # A fixed author and no personal git config, so commits work anywhere (CI included)
    for key, value in {
        "GIT_AUTHOR_NAME": "Sam Writer",
        "GIT_AUTHOR_EMAIL": "sam@example.com",
        "GIT_COMMITTER_NAME": "Sam Writer",
        "GIT_COMMITTER_EMAIL": "sam@example.com",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_CONFIG_NOSYSTEM": "1",
    }.items():
        monkeypatch.setenv(key, value)
    # One global node template, so a project always has a file of its own to commit
    global_dir = tmp_path / "global"
    (global_dir / "templates" / "nodes").mkdir(parents=True)
    (global_dir / "templates" / "nodes" / "Empty.md").write_text("---\ntitle: Empty\n---\n")
    monkeypatch.setattr(settings, "GLOBAL_TEMPLATES_DIR", str(global_dir))


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=cwd, check=True, capture_output=True, text=True
    ).stdout


def make_clone(tmp_path: Path) -> Path:
    """A repo like a fresh clone from GitHub: README, .gitignore and another file, committed."""
    repo = tmp_path / "clone"
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    (repo / "README.md").write_text("# My GitHub repo\n")
    (repo / ".gitignore").write_text("*.log\n")
    (repo / "notes.txt").write_text("notes\n")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "GitHub init")
    return repo


def init_project(path: Path, git_config=None):
    project = SimpleNamespace(
        id="p1",
        name="My Novel",
        description=None,
        git_config=git_config if git_config is not None else {"type": "local", "path": str(path)},
    )
    asyncio.run(GitService(project).initialize_project())


def last_commit(repo: Path):
    subject = git(repo, "log", "-1", "--format=%s").strip()
    files = git(repo, "show", "--name-only", "--format=", "HEAD").split()
    return subject, files


def test_new_folder_gets_its_own_repository(tmp_path):
    project = tmp_path / "Fresh"
    init_project(project)
    assert (project / ".git").is_dir()
    subject, files = last_commit(project)
    assert subject == "Initial commit with project structure and Empty template"
    assert {".gitignore", "README.md"} <= set(files)


def test_clone_root_keeps_user_files(tmp_path):
    repo = make_clone(tmp_path)
    (repo / "draft.txt").write_text("untracked\n")
    (repo / "notes.txt").write_text("staged edit\n")
    git(repo, "add", "notes.txt")

    init_project(repo)

    assert (repo / "README.md").read_text() == "# My GitHub repo\n"
    assert (repo / ".gitignore").read_text() == "*.log\n"
    subject, files = last_commit(repo)
    assert subject == "Add Verbweaver project"
    assert files == ["templates/nodes/Empty.md"]
    # The user's own changes are left exactly as they were
    status = git(repo, "status", "--porcelain")
    assert "M  notes.txt" in status
    assert "?? draft.txt" in status


def test_subfolder_of_clone_uses_the_clone(tmp_path):
    repo = make_clone(tmp_path)
    project = repo / "novel"

    init_project(project)

    assert not (project / ".git").exists()
    subject, files = last_commit(repo)
    assert subject == "Add Verbweaver project"
    assert sorted(files) == ["novel/.gitignore", "novel/README.md", "novel/templates/nodes/Empty.md"]


def test_managed_project_inside_a_repo_still_gets_its_own_repository(tmp_path, monkeypatch):
    # Server-managed projects live under GIT_PROJECTS_ROOT, which in development is inside the
    # Verbweaver checkout; they must not be committed into that repository
    repo = make_clone(tmp_path)
    root = repo / "git-repos"
    monkeypatch.setattr(settings, "GIT_PROJECTS_ROOT", str(root))

    init_project(root / "p1", git_config={})

    assert (root / "p1" / ".git").is_dir()
    assert git(repo, "log", "-1", "--format=%s").strip() == "GitHub init"
