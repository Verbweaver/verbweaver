import logging
from fastapi import APIRouter, Depends, HTTPException, status, Response
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.security import get_current_user
from app.db.session import get_db
from app.models import User
from app.services.git_service import GitService
from app.services.project_paths import PathOutsideProjectError, get_owned_project, is_desktop_user, resolve_in_project
from typing import Dict, Any, Optional, List
from app.services.template_service import PREVIEW_FILTER, TABS_FILTER, _render_blocks, tabs_css, _resolve_dotted, _write_temp_file
from pydantic import BaseModel
import yaml

logger = logging.getLogger(__name__)
router = APIRouter()

import subprocess, tempfile, os
import datetime as _dt
import re as _fm_re
from urllib.parse import quote as _quote, unquote as _unquote

# Leading details block (front matter): optional BOM and blank lines, LF or CRLF.
_FRONTMATTER_RE = _fm_re.compile(r'^\ufeff?(?:[ \t]*\r?\n)*---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|$)', _fm_re.DOTALL)


def _preview_value(v: Any) -> Optional[str]:
    """Text shown for a details field in Preview, or None if it can't be shown inline."""
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, (int, float, str)):
        return str(v)
    if isinstance(v, (_dt.date, _dt.datetime)):
        return v.isoformat()
    if isinstance(v, list):
        # A list of plain values reads as "a, b, c"; lists of groups can't be shown inline
        items = [_preview_value(i) for i in v]
        if all(i is not None and not isinstance(x, list) for i, x in zip(items, v)):
            return ', '.join(items)  # type: ignore[arg-type]
    return None


def fill_frontmatter_variables(md: str) -> str:
    """Replace `$key$` and `$if(key)$...$else$...$endif$` in the body with the page's own details.

    Every top-level field with a simple value (text, number, true/false, date) is used,
    and a list of simple values reads as "a, b, c". Nested fields are skipped. Unknown `$x$` is left alone, so maths still works,
    and `$nodes.x$` (Compiler syntax) is never touched.
    """
    if not md:
        return md
    m = _FRONTMATTER_RE.match(md)
    if not m:
        return md
    try:
        data = yaml.safe_load(m.group(1)) or {}
    except Exception:
        return md
    if not isinstance(data, dict):
        return md
    vars_map: Dict[str, str] = {}
    for k, v in data.items():
        text = _preview_value(v)
        if text is not None:
            vars_map[str(k)] = text

    head, body = md[:m.end()], md[m.end():]

    # $if$/$ifnot$/$else$, nested, with the Compiler's own rules (#182). $for$ blocks and
    # `nodes.` expressions only mean something when compiling, so they're left as written.
    body = _render_blocks(
        body,
        resolve=lambda expr, _item: _resolve_dotted(expr, data),
        defer=lambda kind, expr: kind == 'for' or expr.startswith('nodes.'),
    )
    for key, value in vars_map.items():
        pat = _fm_re.compile(rf"(?<![A-Za-z0-9_\.])\${_fm_re.escape(key)}\$")
        body = pat.sub(lambda _m, _v=value: _v, body)
    return head + body

class PreviewRequest(BaseModel):
    markdown_text: str
    project_path: Optional[str] = None  # desktop only: absolute project folder on this machine
    project_id: Optional[str] = None  # the project folder is looked up on the server (web)
    file_path: Optional[str] = None  # project-relative path of the Markdown file (for resolving relative assets)

@router.post("/preview", response_class=Response)
async def preview_markdown(
    request: PreviewRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Convert Pandoc-flavoured Markdown to standalone HTML for live preview."""
    # Work out which folder images are read from. A client-supplied absolute path is only
    # trusted from the desktop app (whose backend runs on the user's own machine); anyone
    # else must name a project they own, and images can't reach outside it.
    desktop = is_desktop_user(current_user)
    project_root: Optional[str] = None
    if desktop and request.project_path:
        project_root = request.project_path
    elif request.project_id:
        project = await get_owned_project(db, request.project_id, current_user)
        project_root = GitService(project).repo_path
    if project_root and not os.path.isdir(project_root):
        project_root = None
    confine_root = project_root if (project_root and not desktop) else None
    try:
        # Verify pandoc availability (PATH is augmented by Electron main when packaged)
        try:
            _chk = subprocess.run(["pandoc", "--version"], text=True, encoding="utf-8", errors="replace", capture_output=True)
            if _chk.returncode != 0:
                raise FileNotFoundError("pandoc --version returned non-zero")
        except FileNotFoundError:
            logger.error('Pandoc is not installed or not on PATH; preview unavailable')
            raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Pandoc not installed on server")

        # Build pandoc command
        cmd = [
            "pandoc",
            "-f", "markdown+tex_math_dollars+tex_math_single_backslash",
            "-t", "html5",
            "--standalone",
            "--self-contained",  # inline images so preview can render without extra network fetches
            "--mathml",  # render LaTeX math to MathML for in-browser preview without external scripts
            "-o", "-",  # ensure stdout output
        ]
        # Configure resource-path for resolving images
        resource_paths: List[str] = []
        base_dir: Optional[str] = None
        if project_root:
            resource_paths.append(project_root)
            if request.file_path:
                # Use the markdown file's directory, if known
                try:
                    base_dir = resolve_in_project(project_root, os.path.dirname(request.file_path))
                except PathOutsideProjectError:
                    base_dir = None
                if base_dir and os.path.isdir(base_dir):
                    resource_paths.append(base_dir)
                else:
                    base_dir = None
        if resource_paths:
            cmd.extend(["--resource-path", os.pathsep.join(resource_paths)])
        
        # Normalize image paths in markdown to be POSIX-style and project-relative
        import re as _re
        def _confine(p: str) -> str:
            """Web only: find the image the way Pandoc will (project root first, then the
            page's folder) and return its project-relative path, or '' if the first match is
            outside the project or nothing matches."""
            if not confine_root:
                return p
            low = p.lower()
            if not p or low.startswith(('http://', 'https://', 'data:')):
                return p
            decoded = _unquote(p)
            for start in filter(None, [confine_root, base_dir]):
                cand = os.path.abspath(os.path.join(start, decoded))
                if os.path.exists(cand):
                    try:
                        rel = os.path.relpath(cand, confine_root)
                        resolve_in_project(confine_root, rel)
                    except (PathOutsideProjectError, ValueError):
                        return ''
                    return _quote(rel.replace('\\', '/'))
            return ''

        def _rewrite_img_paths(md: str) -> str:
            # Replace backslashes with slashes and strip a single leading slash for project-relative roots
            try:
                if md is None:
                    md = ""
                else:
                    md = str(md)
            except Exception:
                md = ""
            def repl(m: Any) -> str:
                prefix, path, suffix = m.group(1), m.group(2), m.group(3)
                p = path
                low = p.lower()
                if low.startswith('http://') or low.startswith('https://') or low.startswith('mailto:') or low.startswith('#'):
                    return m.group(0)
                p = p.replace('\\', '/')
                if p.startswith('/'):
                    p = p[1:]
                if confine_root:
                    target, sep, rest = p.partition(' ')
                    p = _confine(target.strip('<>')) + sep + rest
                return f"{prefix}{p}{suffix}"
            md = _re.sub(r'(!\[[^\]]*\]\()([^)]*)(\))', repl, md)
            if confine_root:
                # Raw HTML images are embedded by --self-contained too
                def html_repl(m: Any) -> str:
                    return f"{m.group(1)}{_confine(m.group(2))}{m.group(3)}"
                md = _re.sub(r'(<img\b[^>]*?\bsrc\s*=\s*["\'])([^"\']*)(["\'])', html_repl, md, flags=_re.IGNORECASE)
            return md

        # Ensure markdown_text is a string
        incoming_text = request.markdown_text or ""
        normalized_markdown = _rewrite_img_paths(incoming_text)

        # Fill in $field$ from the page's own details block (front matter) so
        # writers see their values in Preview (#177). Only the body is changed;
        # the details block itself is left as written.
        normalized_markdown = fill_frontmatter_variables(normalized_markdown)

        # Show `::: hidden` notes dimmed (#156) and make tables foldable (#187)
        preview_filter_path = _write_temp_file(PREVIEW_FILTER, '.lua')
        cmd.append(f"--lua-filter={preview_filter_path}")
        # Tabbed tables (#188), after the filter above so their tables still fold
        tabs_filter_path = _write_temp_file(TABS_FILTER, '.lua')
        cmd.append(f"--lua-filter={tabs_filter_path}")

        # Create temporary markdown file
        with tempfile.NamedTemporaryFile(mode='w', suffix='.md', 
                                       delete=False, encoding='utf-8') as temp_file:
            temp_file.write(normalized_markdown)
            temp_file_path = temp_file.name
        
        try:
            # Run pandoc with working directory if project path is provided
            if project_root:
                result = subprocess.run(
                    cmd + [temp_file_path],
                    text=True, encoding="utf-8", errors="replace",
                    capture_output=True,
                    cwd=project_root,
                    env=os.environ
                )
            else:
                # Fallback to stdin method if no project path
                result = subprocess.run(
                    cmd,
                    input=normalized_markdown,
                    text=True, encoding="utf-8", errors="replace",
                    capture_output=True,
                    env=os.environ
                )
            
            if result.returncode != 0:
                err = (result.stderr or "").strip()
                # Return a minimal HTML with error so preview pane shows feedback instead of blank
                error_html = f"""<!doctype html><html><body style='font-family: -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif; color:#e5e7eb; background:transparent;'><pre>Preview conversion failed:\n{err or 'Pandoc conversion failed'}</pre></body></html>"""
                return Response(content=error_html, media_type="text/html", status_code=200)
            
            # Get the output
            output = result.stdout or ''
            
        finally:
            # Clean up temporary file
            if 'temp_file_path' in locals() and os.path.exists(temp_file_path):
                os.unlink(temp_file_path)
            for path in (preview_filter_path, tabs_filter_path):
                if os.path.exists(path):
                    os.unlink(path)
        
        # Extract just the body content, removing Pandoc's CSS
        import re
        body_match = re.search(r'<body[^>]*>(.*?)</body>', output, re.DOTALL | re.IGNORECASE)
        if body_match:
            body_content = body_match.group(1)
            # Create clean HTML with scoped styling
            clean_html = f"""<!DOCTYPE html>
<html>
<head>
    <meta charset=\"utf-8\" />
    <style>
        :root {{ color-scheme: light dark; }}
        .markdown-preview {{
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            line-height: 1.6;
            background: transparent;
            margin: 0;
            padding: 0;
            max-width: none;
            width: 100%;
        }}
        .markdown-preview h1, .markdown-preview h2, .markdown-preview h3, .markdown-preview h4, .markdown-preview h5, .markdown-preview h6 {{
            margin-top: 1.5em;
            margin-bottom: 0.5em;
            font-weight: 600;
        }}
        .markdown-preview h1 {{ font-size: 2em; }}
        .markdown-preview h2 {{ font-size: 1.5em; }}
        .markdown-preview h3 {{ font-size: 1.25em; }}
        .markdown-preview p {{ margin-bottom: 1em; }}
        .markdown-preview ul, .markdown-preview ol {{ margin-bottom: 1em; padding-left: 2em; }}
        /* The app's CSS reset removes list markers. revert-layer brings back the ones from
           Pandoc's type attribute (1, a, A, i, I); [type="a"] selectors can't tell a from A. */
        .markdown-preview ol {{ list-style-type: revert-layer; }}
        .markdown-preview ul {{ list-style-type: disc; }}
        .markdown-preview :is(ul, ol) ul {{ list-style-type: circle; }}
        .markdown-preview :is(ul, ol) :is(ul, ol) ul {{ list-style-type: square; }}
        .markdown-preview ul.task-list {{ list-style-type: none; }}
        .markdown-preview li {{ margin-bottom: 0.5em; }}
        .markdown-preview code {{
            background-color: transparent;
            color: inherit;
            padding: 0.2em 0.4em;
            border-radius: 3px;
            font-family: 'Monaco', 'Menlo', 'Ubuntu Mono', monospace;
        }}
        .markdown-preview pre {{
            background-color: rgba(127, 127, 127, 0.12);
            color: inherit;
            padding: 1em;
            border-radius: 5px;
            overflow-x: auto;
            margin: 1em 0;
            border: 1px solid rgba(127, 127, 127, 0.2);
        }}
        .markdown-preview blockquote {{
            border-left: 4px solid rgba(127, 127, 127, 0.4);
            margin: 1em 0;
            padding-left: 1em;
            opacity: 0.8;
        }}
        .markdown-preview table {{
            border-collapse: collapse;
            width: 100%;
            margin: 1em 0;
        }}
        .markdown-preview th, .markdown-preview td {{
            border: 1px solid rgba(127, 127, 127, 0.2);
            padding: 0.5em;
            text-align: left;
        }}
        .markdown-preview th {{
            background-color: rgba(127, 127, 127, 0.1);
        }}
        .markdown-preview details.vw-table {{
            margin: 1em 0;
        }}
        .markdown-preview details.vw-table > summary {{
            cursor: pointer;
            user-select: none;
            font-size: 0.85em;
            font-weight: 600;
            opacity: 0.7;
            margin-bottom: 0.25em;
        }}
        .markdown-preview details.vw-table > table {{
            margin-top: 0;
        }}
{tabs_css('.markdown-preview ')}
        .markdown-preview img {{
            max-width: 100%;
            height: auto;
            display: block;
            margin: 0.5rem 0;
        }}
        .markdown-preview .vw-hidden-note {{
            border-left: 3px dashed rgba(127, 127, 127, 0.5);
            padding-left: 1em;
            margin: 1em 0;
            opacity: 0.55;
        }}
        .markdown-preview .vw-hidden-note::before {{
            content: "Hidden from compiled documents";
            display: block;
            font-size: 0.75em;
            font-weight: 600;
            text-transform: uppercase;
            letter-spacing: 0.05em;
            margin-bottom: 0.5em;
        }}
    </style>
</head>
<body>
<div class="markdown-preview">
{body_content}
</div>
</body>
</html>"""
            return Response(content=clean_html, media_type="text/html")
        else:
            # Fallback to original HTML if body extraction fails
            return Response(content=output, media_type="text/html")
    except FileNotFoundError:
        logger.exception('Pandoc (or a file it needed) was not found during preview')
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Pandoc not installed on server")
    except Exception as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))