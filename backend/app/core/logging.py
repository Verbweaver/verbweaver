"""
Application logging for the Verbweaver backend.

Writes a standard, timestamped log to stdout so `docker logs` and log shippers
collect it, plus an optional size-rotated file when LOG_FILE is set (#207).
"""

import logging
import sys
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Optional

LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s: %(message)s"

# Marks handlers this module added, so calling configure_logging() again
# replaces them instead of stacking duplicates.
_HANDLER_FLAG = "_verbweaver_handler"

# uvicorn configures its own loggers with their own handlers and
# propagate=False. Give them our file handler too so the file holds
# request lines and uncaught tracebacks.
_UVICORN_LOGGERS = ("uvicorn", "uvicorn.error", "uvicorn.access")


def _mark(handler: logging.Handler) -> logging.Handler:
    setattr(handler, _HANDLER_FLAG, True)
    return handler


def _remove_ours(logger: logging.Logger) -> None:
    for handler in list(logger.handlers):
        if getattr(handler, _HANDLER_FLAG, False):
            logger.removeHandler(handler)
            handler.close()


def configure_logging(
    level: Optional[str] = None,
    log_file: Optional[str] = None,
    max_bytes: Optional[int] = None,
    backup_count: Optional[int] = None,
) -> None:
    """Set up the root logger. Arguments default to the LOG_* settings."""
    from app.core.config import settings

    level_name = (level or settings.LOG_LEVEL or "INFO").upper()
    numeric_level = logging.getLevelName(level_name)
    if not isinstance(numeric_level, int):
        numeric_level = logging.INFO
    log_file = log_file if log_file is not None else settings.LOG_FILE
    max_bytes = max_bytes if max_bytes is not None else settings.LOG_MAX_BYTES
    backup_count = backup_count if backup_count is not None else settings.LOG_BACKUP_COUNT

    formatter = logging.Formatter(LOG_FORMAT)
    root = logging.getLogger()
    _remove_ours(root)
    for name in _UVICORN_LOGGERS:
        _remove_ours(logging.getLogger(name))

    stream_handler = _mark(logging.StreamHandler(sys.stdout))
    stream_handler.setFormatter(formatter)
    root.addHandler(stream_handler)
    root.setLevel(numeric_level)

    if log_file:
        path = Path(log_file).expanduser()
        path.parent.mkdir(parents=True, exist_ok=True)
        file_handler = _mark(
            RotatingFileHandler(path, maxBytes=max_bytes, backupCount=backup_count, encoding="utf-8")
        )
        file_handler.setFormatter(formatter)
        root.addHandler(file_handler)
        for name in _UVICORN_LOGGERS:
            uv_logger = logging.getLogger(name)
            # Loggers that propagate reach the root's file handler already
            if not uv_logger.propagate:
                uv_logger.addHandler(file_handler)
