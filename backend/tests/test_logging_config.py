"""Backend writes a standard application log to stdout and an optional rotating file (#207)."""

import logging
from logging.handlers import RotatingFileHandler

import pytest

from app.core.logging import LOG_FORMAT, configure_logging


@pytest.fixture(autouse=True)
def _restore_logging():
    root = logging.getLogger()
    saved_handlers, saved_level = list(root.handlers), root.level
    uvicorn_saved = {
        n: (list(logging.getLogger(n).handlers), logging.getLogger(n).propagate)
        for n in ("uvicorn", "uvicorn.error", "uvicorn.access")
    }
    yield
    for handler in list(root.handlers):
        if handler not in saved_handlers:
            root.removeHandler(handler)
            handler.close()
    root.setLevel(saved_level)
    for name, (handlers, propagate) in uvicorn_saved.items():
        logging.getLogger(name).handlers = handlers
        logging.getLogger(name).propagate = propagate


def _ours(logger: logging.Logger):
    return [h for h in logger.handlers if getattr(h, "_verbweaver_handler", False)]


def test_writes_formatted_lines_to_log_file(tmp_path):
    log_file = tmp_path / "logs" / "backend.log"
    configure_logging(level="INFO", log_file=str(log_file))

    logging.getLogger("app.test").info("hello %s", "log")
    logging.getLogger("app.test").debug("hidden at INFO")
    for h in _ours(logging.getLogger()):
        h.flush()

    text = log_file.read_text(encoding="utf-8")
    assert "INFO app.test: hello log" in text
    assert "hidden at INFO" not in text


def test_exception_traceback_reaches_the_file(tmp_path):
    log_file = tmp_path / "backend.log"
    configure_logging(level="INFO", log_file=str(log_file))
    try:
        raise ValueError("boom")
    except ValueError:
        logging.getLogger("app.test").exception("Refresh failed")
    for h in _ours(logging.getLogger()):
        h.flush()

    text = log_file.read_text(encoding="utf-8")
    assert "ERROR app.test: Refresh failed" in text
    assert "Traceback" in text and "ValueError: boom" in text


def test_calling_twice_does_not_duplicate_handlers(tmp_path):
    log_file = tmp_path / "backend.log"
    configure_logging(level="INFO", log_file=str(log_file))
    configure_logging(level="WARNING", log_file=str(log_file))

    ours = _ours(logging.getLogger())
    assert len(ours) == 2  # one stdout, one file
    assert sum(isinstance(h, RotatingFileHandler) for h in ours) == 1
    assert logging.getLogger().level == logging.WARNING
    assert all(h.formatter._fmt == LOG_FORMAT for h in ours)


def test_uvicorn_access_log_goes_to_the_file(tmp_path):
    access = logging.getLogger("uvicorn.access")
    access.propagate = False  # as uvicorn's own config sets it
    log_file = tmp_path / "backend.log"
    configure_logging(level="INFO", log_file=str(log_file))

    access.info("GET /health 200")
    for h in _ours(logging.getLogger()):
        h.flush()
    assert "GET /health 200" in log_file.read_text(encoding="utf-8")


def test_without_log_file_only_stdout(tmp_path):
    configure_logging(level="INFO", log_file="")
    ours = _ours(logging.getLogger())
    assert len(ours) == 1
    assert not isinstance(ours[0], RotatingFileHandler)


def test_unknown_level_falls_back_to_info():
    configure_logging(level="NOT-A-LEVEL", log_file="")
    assert logging.getLogger().level == logging.INFO
