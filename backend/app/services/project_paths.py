"""
Helpers for resolving paths inside a project and loading a project the user owns.
"""
import os
from typing import Optional

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Project, User


class PathOutsideProjectError(ValueError):
    """Raised when a project-relative path would point outside the project folder."""


def resolve_in_project(root: str, *parts: str) -> str:
    """Join `parts` onto the project root and return the absolute path.

    Raises PathOutsideProjectError if the result is not the root or inside it
    (for example `../x`, an absolute path, or a different drive). Symlinks are not
    followed, so a symlinked folder inside the project still works.
    """
    root_abs = os.path.abspath(root)
    rel = [str(p).replace('\\', '/') for p in parts if p not in (None, '')]
    for p in rel:
        if os.path.isabs(p) or p.startswith('/') or (len(p) > 1 and p[1] == ':'):
            raise PathOutsideProjectError(f"Path is outside the project: {p}")
    full = os.path.abspath(os.path.join(root_abs, *rel))
    try:
        inside = os.path.commonpath([os.path.normcase(root_abs), os.path.normcase(full)]) == os.path.normcase(root_abs)
    except ValueError:  # different drives on Windows
        inside = False
    if not inside:
        raise PathOutsideProjectError(f"Path is outside the project: {'/'.join(rel)}")
    return full


def is_desktop_user(user: Optional[User]) -> bool:
    return bool(user) and getattr(user, 'provider', None) == 'desktop'


async def get_owned_project(db: AsyncSession, project_id: str, user: User) -> Project:
    """Return the project if `user` owns it, else raise 404."""
    result = await db.execute(
        select(Project).where(Project.id == project_id, Project.user_id == user.id)
    )
    project = result.scalar_one_or_none()
    if not project:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    return project
