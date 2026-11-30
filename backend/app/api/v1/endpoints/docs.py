"""
API Endpoints for serving documentation files.
"""
import json
import os
import re
import aiofiles # For async file operations
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, PlainTextResponse
from starlette.status import HTTP_404_NOT_FOUND
from typing import List, Optional, Set, Tuple
import logging

# Assuming a DocFile schema similar to what's needed by the frontend
from pydantic import BaseModel

logger = logging.getLogger(__name__)
router = APIRouter()

# Define the path to the documentation directory
# This should be relative to the root of the backend application
# __file__ is backend/app/api/v1/endpoints/docs.py
# We want to go up to the project root (verbweaver/) and then into docs/
DOCS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', '..', '..', 'docs')
# This path calculation is a bit fragile. Consider using settings.DOCS_DIR if defined
# or a more robust way to get the project root.
# For now, assuming backend/app/api/v1/endpoints/docs.py -> backend/docs

class DocFileSchema(BaseModel):
    name: str  # filename, e.g. "getting-started.md"
    path: str  # filename
    type: str  # 'file'
    title: str  # first H1 of the doc, else the filename


_FENCE_RE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
_H1_RE = re.compile(r"^\s{0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$")
_FRONT_MATTER_END_RE = re.compile(r"^(---|\.\.\.)\s*$")


def _extract_doc_title(content: str, fallback: str) -> str:
    """Return the first level-1 ATX heading, skipping front matter and code fences."""
    lines = content.splitlines()
    start = 0
    if lines and lines[0].strip() == "---":
        for idx in range(1, len(lines)):
            if _FRONT_MATTER_END_RE.match(lines[idx]):
                start = idx + 1
                break
    fence: Optional[str] = None
    for line in lines[start:]:
        fence_match = _FENCE_RE.match(line)
        if fence_match:
            marker = fence_match.group(1)
            if fence is None:
                fence = marker
            elif marker[0] == fence[0] and len(marker) >= len(fence):
                fence = None
            continue
        if fence is not None:
            continue
        h1 = _H1_RE.match(line)
        if h1 and h1.group(1).strip():
            return h1.group(1).strip()
    return fallback


# Variant blocks in a guide (#137): lines between "<!-- only: desktop -->" (or "web") and
# "<!-- /only -->" are shown only in that variant. HTML comments stay invisible on GitHub.
_ONLY_OPEN_RE = re.compile(r"^\s{0,3}<!--\s*only:\s*(desktop|web)\s*-->\s*$", re.IGNORECASE)
_ONLY_CLOSE_RE = re.compile(r"^\s{0,3}<!--\s*/only\s*-->\s*$", re.IGNORECASE)


def _filter_doc_for_variant(content: str, variant: str) -> str:
    """Drop blocks marked for the other variant and remove the marker lines.

    Markers inside code fences are left alone. An unclosed block runs to the end of the doc.
    """
    out: List[str] = []
    fence: Optional[str] = None
    block: Optional[str] = None  # variant of the open block, if any
    for line in content.splitlines(keepends=True):
        if fence is None and block is None:
            m = _ONLY_OPEN_RE.match(line)
            if m:
                block = m.group(1).lower()
                continue
        elif fence is None and block is not None and _ONLY_CLOSE_RE.match(line):
            block = None
            continue
        fence_match = _FENCE_RE.match(line)
        if fence_match:
            marker = fence_match.group(1)
            if fence is None:
                fence = marker
            elif marker[0] == fence[0] and len(marker) >= len(fence):
                fence = None
        if block is None or block == variant:
            out.append(line)
    return "".join(out)


def _help_sort_key(doc: "DocFileSchema") -> Tuple[int, str]:
    """README first (the default page), then case-insensitive by title."""
    return (0 if doc.name.lower() == "readme.md" else 1, doc.title.casefold())

def _docs_hidden_on_web() -> Set[str]:
    """Docs that don't apply to the web version, from docs/help-docs.json ("hiddenOn": {"web": [...]}).

    A missing or unreadable manifest hides nothing.
    """
    try:
        with open(os.path.join(DOCS_DIR, "help-docs.json"), encoding="utf-8") as f:
            hidden = json.load(f).get("hiddenOn", {}).get("web", [])
    except (OSError, ValueError, AttributeError) as e:
        logger.warning(f"Could not read docs/help-docs.json; showing all docs: {e}")
        return set()
    return {str(name).lower() for name in hidden} if isinstance(hidden, list) else set()


@router.get("", response_model=List[DocFileSchema])
async def list_documentation_files():
    """Lists all Markdown documentation files."""
    doc_files: List[DocFileSchema] = []
    try:
        if not os.path.exists(DOCS_DIR) or not os.path.isdir(DOCS_DIR):
            logger.error(f"Documentation directory not found or is not a directory: {DOCS_DIR}")
            raise HTTPException(status_code=HTTP_404_NOT_FOUND, detail="Documentation directory not found.")

        hidden = _docs_hidden_on_web()
        for item in os.listdir(DOCS_DIR):
            item_path = os.path.join(DOCS_DIR, item)
            if item.lower() in hidden:
                continue
            if item.endswith('.md') and os.path.isfile(item_path):
                title = item
                try:
                    async with aiofiles.open(item_path, mode='r', encoding='utf-8') as f:
                        title = _extract_doc_title(await f.read(), item)
                except (OSError, UnicodeDecodeError) as e:
                    logger.warning(f"Could not read doc title from {item_path}: {e}")
                doc_files.append(DocFileSchema(
                    name=item,
                    path=item,  # Just the filename, e.g., "getting-started.md"
                    type='file',
                    title=title,
                ))
        doc_files.sort(key=_help_sort_key)
        return doc_files
    except Exception as e:
        logger.error(f"Error listing documentation files: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Could not retrieve documentation list.")

DOC_IMAGE_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
}


@router.get("/images/{filename}")
async def get_documentation_image(filename: str):
    """Serves an image referenced by the docs (docs/images/<filename>)."""
    media_type = DOC_IMAGE_TYPES.get(os.path.splitext(filename)[1].lower())
    if media_type is None or "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="Invalid image name.")

    images_dir = os.path.abspath(os.path.join(DOCS_DIR, "images"))
    file_path = os.path.abspath(os.path.join(images_dir, filename))
    if os.path.dirname(file_path) != images_dir:
        raise HTTPException(status_code=403, detail="Access forbidden.")
    if not os.path.isfile(file_path):
        raise HTTPException(status_code=HTTP_404_NOT_FOUND, detail=f"Image '{filename}' not found.")
    return FileResponse(file_path, media_type=media_type)


@router.get("/{filename}", response_class=PlainTextResponse)
async def get_documentation_file(filename: str):
    """Retrieves the content of a specific Markdown documentation file."""
    if '..' in filename or not filename.endswith('.md'):
        raise HTTPException(status_code=400, detail="Invalid filename.")
    if filename.lower() in _docs_hidden_on_web():
        raise HTTPException(status_code=HTTP_404_NOT_FOUND, detail=f"Documentation file '{filename}' not found.")

    file_path = os.path.join(DOCS_DIR, filename)
    # Security check: Ensure the resolved path is still within DOCS_DIR
    if not os.path.abspath(file_path).startswith(os.path.abspath(DOCS_DIR)):
        raise HTTPException(status_code=403, detail="Access forbidden.")

    try:
        async with aiofiles.open(file_path, mode='r', encoding='utf-8') as f:
            content = await f.read()
        return _filter_doc_for_variant(content, "web")
    except FileNotFoundError:
        logger.warning(f"Documentation file not found: {filename} at {file_path}")
        raise HTTPException(status_code=HTTP_404_NOT_FOUND, detail=f"Documentation file '{filename}' not found.")
    except Exception as e:
        logger.error(f"Error reading documentation file {filename}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Could not retrieve documentation file '{filename}'.") 