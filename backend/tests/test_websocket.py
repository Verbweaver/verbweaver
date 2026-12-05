"""Live refresh over the project websocket (issue #172)."""

import json
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app import websocket as ws


class _User:
    id = "user-1"


@pytest.fixture
def client(tmp_path, monkeypatch):
    repo = tmp_path / "repo"
    (repo / "nodes").mkdir(parents=True)
    (repo / ".git").mkdir()

    async def fake_authorize(token, project_id):
        if token == "good" and project_id == "proj-uuid":
            return _User(), str(repo)
        return None

    monkeypatch.setattr(ws, "authorize", fake_authorize)
    monkeypatch.setattr(ws, "manager", ws.ConnectionManager())
    app = FastAPI()
    app.websocket("/ws/{project_id}")(ws.websocket_endpoint)
    with TestClient(app) as c:
        c.repo = repo
        yield c
    assert ws.manager.project_watchers == {}, "observer left running after disconnect"


def _receive(conn, timeout=5.0):
    """receive_json with a deadline, skipping pongs."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        msg = conn.receive_json()
        if msg.get("type") != "pong":
            return msg
    raise AssertionError("no message")


def test_rejects_bad_token(client):
    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect("/ws/proj-uuid?token=bad") as conn:
            conn.receive_json()
    assert exc.value.code == 4001


def test_accepts_string_project_id_and_pings(client):
    with client.websocket_connect("/ws/proj-uuid?token=good") as conn:
        hello = conn.receive_json()
        assert hello["type"] == "connection" and hello["project_id"] == "proj-uuid"
        conn.send_text(json.dumps({"type": "ping"}))
        assert conn.receive_json() == {"type": "pong"}


def test_burst_of_changes_is_one_message_with_relative_paths(client):
    with client.websocket_connect("/ws/proj-uuid?token=good") as conn:
        conn.receive_json()  # connection
        time.sleep(0.2)  # let the observer settle
        for i in range(5):
            (client.repo / "nodes" / f"n{i}.md").write_text(f"# {i}\n")
        (client.repo / ".git" / "index").write_text("ignored")
        (client.repo / "nodes" / "draft.md.swp").write_text("ignored")

        msg = _receive(conn)
        assert msg["type"] == "file_change"
        assert {f"nodes/n{i}.md" for i in range(5)} <= set(msg["paths"])
        assert all(not p.startswith("/") and ".git/" not in p for p in msg["paths"])
        assert not any(p.endswith(".swp") for p in msg["paths"])
        # The burst was coalesced: everything arrived in this one message
        assert sum(p.startswith("nodes/n") for p in msg["paths"]) == 5


def test_gitignore_is_not_ignored():
    assert ws.is_ignored(".git/HEAD")
    assert ws.is_ignored("nodes/__pycache__/x.pyc")
    assert ws.is_ignored("nodes/a.md~")
    assert not ws.is_ignored(".gitignore")
    assert not ws.is_ignored("nodes/a.md")
