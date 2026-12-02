"""
Default project README: the template text and how it reaches a project.

The template lives in ``assets/templates/projects/README.md``. The backend
Docker image is built from ``backend/`` only, so it carries a copy below in
``DEFAULT_PROJECT_README``; ``tests/test_project_readme.py`` keeps the two the same.
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Optional

from app.core.config import settings

ASSETS_PROJECT_README = (
    Path(__file__).resolve().parents[3] / "assets" / "templates" / "projects" / "README.md"
)

DEFAULT_PROJECT_README = """# {{ PROJECT_NAME }}

{{ PROJECT_DESCRIPTION }}

This is a Verbweaver project. Open it in Verbweaver to write, link and plan your pages, then export them as one document.

## What's in this folder

- `README.md`: this page. It opens first in the Editor and the Viewer.
- `nodes/`: your pages, as Markdown files. Each page can also be a task; its details are stored in the block between the `---` lines at the top.
- `uploads/`: files you upload or attach to pages, such as images.
- `templates/`: starting layouts for new pages (`templates/nodes/`) and for exported documents (`templates/compiler/`).
- `.verbweaver/`: project settings. Leave this folder as it is.

## Pages in Verbweaver

- **Editor:** write and format your pages, with a preview. Change a page's details without touching the `---` block, and paste or drop pictures straight into a page.
- **Viewer:** read your project the way it will look when exported, with no editing tools. Nothing you do there changes your files.
- **Graph:** see how pages connect, with the Mind Map, Outline, Group and Progression views.
- **Tasks:** track work on a board, a calendar, a to-do list (overdue, today and unscheduled), or charts.
- **Version Control:** save versions of the project and look back at earlier ones.
- **Compiler:** export pages as PDF, Word, HTML, EPUB and more, using templates.

Each page has a **Help** button with a guide.

## Tips

- Choose the starting layout for new pages in **Settings → Project → Default Template**.
- Set up your task columns with **Manage Statuses** in the same place.

## Version history

This folder is a Git repository, so every version you save in **Version Control** is kept here, and you can sync it with GitHub or another Git host.
"""

_NAME_RE = re.compile(r"\{\{\s*PROJECT_NAME\s*\}\}")
_DESC_RE = re.compile(r"\{\{\s*PROJECT_DESCRIPTION\s*\}\}")


def default_project_readme() -> str:
    """The built-in template: the repo asset when present, else the embedded copy."""
    try:
        if ASSETS_PROJECT_README.is_file():
            return ASSETS_PROJECT_README.read_text(encoding="utf-8")
    except OSError:
        pass
    return DEFAULT_PROJECT_README


def project_readme_template(global_dir: Optional[str] = None) -> str:
    """The template a new project uses: the global copy if there is one, else the default."""
    base = Path(global_dir or settings.GLOBAL_TEMPLATES_DIR)
    for candidate in (base / "projects" / "README.md", base / "project" / "README.md"):
        try:
            if candidate.is_file():
                return candidate.read_text(encoding="utf-8")
        except OSError:
            continue
    return default_project_readme()


def render_project_readme(template: str, name: Optional[str], description: Optional[str]) -> str:
    """Fill in ``{{ PROJECT_NAME }}`` and ``{{ PROJECT_DESCRIPTION }}``."""
    name_text = (name or "").strip() or "Project"
    desc_text = (description or "").strip()
    out = _NAME_RE.sub(lambda _m: name_text, template)
    return _DESC_RE.sub(lambda _m: desc_text, out)


def write_project_readme(
    project_path: str | Path,
    name: Optional[str],
    description: Optional[str],
    *,
    overwrite: bool = False,
    global_dir: Optional[str] = None,
) -> bool:
    """Write README.md into a project. Returns True if a file was written."""
    target = Path(project_path) / "README.md"
    if target.exists() and not overwrite:
        return False
    content = render_project_readme(project_readme_template(global_dir), name, description)
    target.write_text(content, encoding="utf-8")
    return True
