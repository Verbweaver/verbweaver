"""
Plain-language messages for failed PDF exports (#212).

Pandoc passes the LaTeX engine's output through as its error. That output is
long and technical, and the frontend used to replace any of it with
"pdflatex not found". These helpers keep the real cause, shorten it, and add
a hint for the failures we know how to fix.
"""

import re
from typing import Callable, List, Optional, Sequence, Tuple, Union

from app.services.font_service import friendly_font_error

# Pandoc: "pdflatex not found. Please select a different --pdf-engine or install pdflatex"
_ENGINE_MISSING = re.compile(
    r"(?:^|\n)\s*\S+ not found\. Please select a different --pdf-engine|could not find executable",
    re.IGNORECASE,
)

_MISSING_PACKAGE = re.compile(r"File `([^']+\.(?:sty|cls))' not found", re.IGNORECASE)

_Hint = Union[str, Callable[[re.Match], str]]

_HINTS: List[Tuple[re.Pattern, _Hint]] = [
    (
        re.compile(r"not checked for updates as a MiKTeX user", re.IGNORECASE),
        "MiKTeX needs to check for updates before it can make PDFs. "
        "Open MiKTeX Console, click Check for updates, then export again.",
    ),
    (
        _MISSING_PACKAGE,
        lambda m: (
            f"The LaTeX package {m.group(1)} is missing. With MiKTeX, open MiKTeX Console, go to "
            "Settings → General, set Install missing packages on-the-fly to Always, then export again."
        ),
    ),
]

# Pandoc's own closing line, which says nothing about the cause
_NOISE = re.compile(r"^Error producing PDF\.?$", re.IGNORECASE)
_IMPORTANT = re.compile(r"^!|error|issue|fatal", re.IGNORECASE)

_MAX_LINES = 3
_MAX_CHARS = 400


def engine_missing(stderr: str) -> bool:
    """True when Pandoc says the PDF engine itself isn't installed."""
    return bool(_ENGINE_MISSING.search(stderr or ""))


def known_pdf_error(stderr: str) -> Optional[str]:
    """A plain-language message for a failure we know how to fix, else None."""
    stderr = stderr or ""
    font = friendly_font_error(stderr)
    if font:
        return font
    for pattern, hint in _HINTS:
        m = pattern.search(stderr)
        if m:
            return hint(m) if callable(hint) else hint
    return None


def summarize_engine_output(stderr: str, engine: str = "") -> str:
    """The few lines of engine output that say what went wrong."""
    prefix = f"{engine}:" if engine else None
    lines: List[str] = []
    for raw in (stderr or "").splitlines():
        line = raw.strip()
        if prefix and line.lower().startswith(prefix.lower()):
            line = line[len(prefix):].strip()
        if not line or _NOISE.match(line) or line in lines:
            continue
        lines.append(line)
    chosen = [l for l in lines if _IMPORTANT.search(l)] or lines
    text = " ".join(chosen[:_MAX_LINES])
    if len(text) > _MAX_CHARS:
        text = text[: _MAX_CHARS - 1].rstrip() + "…"
    return text


def pdf_engine_error(attempts: Sequence[Tuple[str, str]]) -> str:
    """The message for a failed PDF export.

    `attempts` lists each (engine, stderr) that was tried, in order.
    """
    for _, stderr in attempts:
        known = known_pdf_error(stderr)
        if known:
            return known

    ran = [(engine, stderr) for engine, stderr in attempts if not engine_missing(stderr)]
    if not ran:
        tried = ", ".join(engine for engine, _ in attempts) or "none"
        return (f"No PDF engine was found (tried {tried}). Install a LaTeX distribution such as "
                "MiKTeX or TeX Live. See Settings → Dependencies.")

    engine, stderr = ran[-1]
    message = f"PDF export failed ({engine}): {summarize_engine_output(stderr, engine) or 'no message'}"
    others = [e for e, _ in ran[:-1] if e != engine]
    if others:
        message += f" ({', '.join(others)} also failed.)"
    return message
