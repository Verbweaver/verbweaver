"""Plain-language messages for failed PDF exports (#212)."""

import os
import shutil
import stat

import pytest

from app.services.pdf_errors import (
    engine_missing,
    known_pdf_error,
    pdf_engine_error,
    summarize_engine_output,
)
from app.services.template_service import TemplateService

MIKTEX_UPDATES = (
    "{e}: major issue: So far, you have not checked for updates as a MiKTeX user.\n"
    "{e}: major issue: So far, you have not checked for updates as a MiKTeX user.\n"
    "Error producing PDF.\n"
)


def _missing(engine):
    return f"{engine} not found. Please select a different --pdf-engine or install {engine}"


def test_miktex_update_check_gets_a_hint_not_not_found():
    msg = pdf_engine_error([
        ("xelatex", MIKTEX_UPDATES.format(e="xelatex")),
        ("pdflatex", MIKTEX_UPDATES.format(e="pdflatex")),
    ])
    assert "Check for updates" in msg
    assert "not found" not in msg


def test_not_found_only_when_every_engine_is_missing():
    msg = pdf_engine_error([("xelatex", _missing("xelatex")), ("pdflatex", _missing("pdflatex"))])
    assert msg.startswith("No PDF engine was found (tried xelatex, pdflatex)")
    assert engine_missing("pandoc: could not find executable xelatex")
    assert not engine_missing(MIKTEX_UPDATES.format(e="pdflatex"))


def test_engine_error_is_shown_and_names_the_engine_that_ran():
    latex = (
        "Error producing PDF.\n"
        "! Undefined control sequence.\n"
        "l.42 \\foo\n"
    )
    msg = pdf_engine_error([("xelatex", _missing("xelatex")), ("pdflatex", latex)])
    assert msg == "PDF export failed (pdflatex): ! Undefined control sequence."


def test_both_engines_ran_and_failed():
    msg = pdf_engine_error([
        ("xelatex", "! LaTeX Error: first problem."),
        ("pdflatex", "! LaTeX Error: second problem."),
    ])
    assert "(pdflatex)" in msg and "second problem" in msg
    assert "(xelatex also failed.)" in msg


def test_font_errors_keep_their_message():
    msg = pdf_engine_error([("xelatex", '! Package fontspec Error: The font "Nope" cannot be found.')])
    assert "'Nope' isn't installed" in msg


def test_missing_latex_package_hint():
    msg = known_pdf_error("! LaTeX Error: File `rerunfilecheck.sty' not found.")
    assert "rerunfilecheck.sty" in msg and "on-the-fly" in msg
    assert known_pdf_error("something else") is None


def test_summary_is_short_and_deduplicated():
    noisy = "\n".join(["pdflatex: error: same line"] * 5 + [f"! error {i}" for i in range(10)])
    text = summarize_engine_output(noisy, "pdflatex")
    assert text == "error: same line ! error 0 ! error 1"
    assert len(summarize_engine_output("! " + "x" * 1000)) <= 400


@pytest.mark.skipif(shutil.which("pandoc") is None or os.name == "nt",
                    reason="needs pandoc and POSIX shell scripts")
def test_export_reports_miktex_message_end_to_end(tmp_path, monkeypatch):
    """Real Pandoc, fake LaTeX engines that fail the way an un-updated MiKTeX does."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    scripts = {"tectonic": "exit 1\n"}  # tectonic "not available": use xelatex first
    for engine in ("xelatex", "pdflatex"):
        scripts[engine] = "".join(
            f"echo '{line}' >&2\n" for line in MIKTEX_UPDATES.format(e=engine).splitlines()[:2]
        ) + "exit 1\n"
    for name, body in scripts.items():
        path = bin_dir / name
        path.write_text("#!/bin/sh\n" + body)
        path.chmod(path.stat().st_mode | stat.S_IEXEC)
    pandoc_dir = os.path.dirname(shutil.which("pandoc"))
    monkeypatch.setenv("PATH", os.pathsep.join([str(bin_dir), pandoc_dir, "/bin"]))

    ok, msg = TemplateService(str(tmp_path)).convert_with_pandoc(
        "# Hi\n", "pdf", str(tmp_path / "o.pdf"), str(tmp_path), {})
    assert not ok
    assert "Check for updates" in msg
    assert "not found" not in msg
