"""
WebSocket endpoint for live project updates (issue #172).

Each connected project gets one watchdog observer on its repository. File events arrive on
the observer thread, are handed to the event loop, coalesced over a short window, and sent
to every client of that project as one ``file_change`` message with repo-relative paths.
"""

import asyncio
import json
import logging
import os
from datetime import datetime
from typing import Dict, Optional, Set

from fastapi import HTTPException, Query, WebSocket, WebSocketDisconnect
from sqlalchemy import select
from watchdog.events import FileSystemEvent, FileSystemEventHandler
from watchdog.observers import Observer

from app.core.security import get_current_user
from app.db.session import AsyncSessionLocal
from app.models import Project, User
from app.services.git_service import GitService

logger = logging.getLogger(__name__)

# How long to collect file events before notifying clients. A `git pull` that touches
# hundreds of files then produces one message instead of hundreds.
COALESCE_SECONDS = 0.3

IGNORED_DIRS = {".git", "__pycache__", "node_modules"}
IGNORED_SUFFIXES = (".swp", ".swx", ".tmp", ".pyc", "~")


def is_ignored(rel_path: str) -> bool:
    """True for paths inside ignored directories or with editor/temp-file suffixes."""
    parts = rel_path.replace("\\", "/").split("/")
    if any(part in IGNORED_DIRS for part in parts):
        return True
    return parts[-1].endswith(IGNORED_SUFFIXES)


class ProjectWatch:
    """A watchdog observer for one project plus its pending, not-yet-sent changes."""

    def __init__(self, manager: "ConnectionManager", project_id: str, repo_path: str):
        self.manager = manager
        self.project_id = project_id
        self.repo_path = repo_path
        self.pending: Set[str] = set()
        self.flush_handle: Optional[asyncio.TimerHandle] = None
        self.observer = Observer()
        self.observer.schedule(_RepoEventHandler(self), repo_path, recursive=True)

    def relative(self, abs_path: str) -> str:
        try:
            rel = os.path.relpath(abs_path, self.repo_path)
        except ValueError:  # different drive on Windows
            return ""
        return rel.replace(os.sep, "/")

    def add_change(self, rel_path: str) -> None:
        """Runs on the event loop. Queue a path and schedule one flush per window."""
        self.pending.add(rel_path)
        if self.flush_handle is None:
            loop = asyncio.get_running_loop()
            self.flush_handle = loop.call_later(COALESCE_SECONDS, self._flush)

    def _flush(self) -> None:
        self.flush_handle = None
        if not self.pending:
            return
        paths = sorted(self.pending)
        self.pending.clear()
        asyncio.ensure_future(
            self.manager.broadcast_to_project(
                self.project_id,
                {
                    "type": "file_change",
                    "paths": paths,
                    "timestamp": datetime.now().isoformat(),
                },
            )
        )

    def stop(self) -> None:
        if self.flush_handle is not None:
            self.flush_handle.cancel()
            self.flush_handle = None
        self.observer.stop()
        self.observer.join(timeout=5)


class _RepoEventHandler(FileSystemEventHandler):
    """Forwards watchdog events (observer thread) to the project's event loop."""

    def __init__(self, watch: ProjectWatch):
        self.watch = watch

    def on_any_event(self, event: FileSystemEvent) -> None:
        if event.event_type in ("opened", "closed", "closed_no_write"):
            return
        if event.is_directory and event.event_type == "modified":
            return
        for abs_path in (event.src_path, getattr(event, "dest_path", "")):
            if not abs_path:
                continue
            rel = self.watch.relative(os.fsdecode(abs_path))
            if not rel or rel.startswith("..") or is_ignored(rel):
                continue
            self.watch.manager.notify_file_change(self.watch.project_id, rel)


class ConnectionManager:
    def __init__(self):
        self.active_connections: Dict[str, Set[WebSocket]] = {}  # project_id -> sockets
        self.project_watchers: Dict[str, ProjectWatch] = {}
        self.user_projects: Dict[WebSocket, str] = {}  # socket -> project_id
        self.loop: Optional[asyncio.AbstractEventLoop] = None

    async def connect(self, websocket: WebSocket, project_id: str, repo_path: str) -> None:
        self.loop = asyncio.get_running_loop()
        await websocket.accept()
        self.active_connections.setdefault(project_id, set()).add(websocket)
        self.user_projects[websocket] = project_id
        if project_id not in self.project_watchers:
            self.start_file_watching(project_id, repo_path)

    async def disconnect(self, websocket: WebSocket) -> None:
        project_id = self.user_projects.pop(websocket, None)
        if project_id is None:
            return
        sockets = self.active_connections.get(project_id)
        if sockets is not None:
            sockets.discard(websocket)
            if not sockets:
                del self.active_connections[project_id]
                watch = self.project_watchers.pop(project_id, None)
                if watch is not None:
                    # Observer.join blocks, so keep it off the event loop
                    await asyncio.to_thread(watch.stop)
                    logger.info("Stopped file watching for project %s", project_id)

    def start_file_watching(self, project_id: str, repo_path: str) -> None:
        if not os.path.isdir(repo_path):
            logger.warning("Not watching project %s: %s is not a directory", project_id, repo_path)
            return
        watch = ProjectWatch(self, project_id, repo_path)
        watch.observer.start()
        self.project_watchers[project_id] = watch
        logger.info("Started file watching for project %s at %s", project_id, repo_path)

    def notify_file_change(self, project_id: str, rel_path: str) -> None:
        """Called from the watchdog thread. Hands the change to the event loop."""
        loop = self.loop
        if loop is None or loop.is_closed():
            return
        loop.call_soon_threadsafe(self._queue_change, project_id, rel_path)

    def _queue_change(self, project_id: str, rel_path: str) -> None:
        watch = self.project_watchers.get(project_id)
        if watch is not None:
            watch.add_change(rel_path)

    async def send_personal_message(self, message: str, websocket: WebSocket) -> None:
        await websocket.send_text(message)

    async def broadcast_to_project(self, project_id: str, message: dict) -> None:
        """Broadcast a message to all connections for a project."""
        message_str = json.dumps(message)
        disconnected = []
        for connection in list(self.active_connections.get(project_id, ())):
            try:
                await connection.send_text(message_str)
            except Exception:
                disconnected.append(connection)
        for conn in disconnected:
            await self.disconnect(conn)


manager = ConnectionManager()


async def authorize(token: str, project_id: str) -> Optional[tuple[User, str]]:
    """Resolve the token's user and the repo path of a project they own, or None."""
    async with AsyncSessionLocal() as db:
        try:
            user = await get_current_user(token=token, db=db)
        except HTTPException:
            return None
        result = await db.execute(
            select(Project).where(Project.id == project_id, Project.user_id == user.id)
        )
        project = result.scalar_one_or_none()
        if project is None:
            return None
        return user, GitService(project).repo_path


async def websocket_endpoint(websocket: WebSocket, project_id: str, token: str = Query(...)):
    """WebSocket endpoint for live updates to a project's files."""
    auth = await authorize(token, project_id)
    if auth is None:
        await websocket.close(code=4001, reason="Unauthorized")
        return
    user, repo_path = auth

    await manager.connect(websocket, project_id, repo_path)
    try:
        await manager.send_personal_message(
            json.dumps(
                {
                    "type": "connection",
                    "status": "connected",
                    "project_id": project_id,
                    "user_id": user.id,
                }
            ),
            websocket,
        )

        while True:
            data = await websocket.receive_text()
            try:
                message = json.loads(data)
            except json.JSONDecodeError:
                await manager.send_personal_message(
                    json.dumps({"type": "error", "message": "Invalid JSON"}), websocket
                )
                continue

            if message.get("type") == "ping":
                await manager.send_personal_message(json.dumps({"type": "pong"}), websocket)
            elif message.get("type") == "refresh":
                await manager.broadcast_to_project(
                    project_id,
                    {"type": "refresh_required", "timestamp": datetime.now().isoformat()},
                )
    except WebSocketDisconnect:
        pass
    except Exception as e:
        logger.error("WebSocket error: %s", e)
    finally:
        await manager.disconnect(websocket)
