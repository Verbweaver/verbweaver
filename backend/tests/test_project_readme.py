"""Default project README: template text and how it reaches a project (issue #200)."""

from app.services import project_readme
from app.services.project_readme import (
    ASSETS_PROJECT_README,
    DEFAULT_PROJECT_README,
    default_project_readme,
    render_project_readme,
    write_project_readme,
)


def test_embedded_copy_matches_assets_template():
    # The Docker image has no assets/ folder, so it relies on the embedded copy.
    assert ASSETS_PROJECT_README.is_file()
    assert DEFAULT_PROJECT_README == ASSETS_PROJECT_README.read_text(encoding="utf-8")


def test_default_template_mentions_viewer():
    assert "**Viewer:**" in default_project_readme()


def test_default_falls_back_to_embedded_copy(tmp_path, monkeypatch):
    monkeypatch.setattr(project_readme, "ASSETS_PROJECT_README", tmp_path / "missing.md")
    assert default_project_readme() == DEFAULT_PROJECT_README


def test_render_fills_placeholders_with_any_spacing():
    out = render_project_readme("# {{PROJECT_NAME}}\n\n{{  PROJECT_DESCRIPTION }}\n", "Novel", " A story. ")
    assert out == "# Novel\n\nA story.\n"


def test_render_handles_missing_name_and_backslashes():
    out = render_project_readme("# {{ PROJECT_NAME }}\n{{ PROJECT_DESCRIPTION }}", None, r"C:\notes")
    assert out == "# Project\nC:\\notes"


def test_write_uses_default_when_global_dir_is_empty(tmp_path):
    project = tmp_path / "proj"
    project.mkdir()
    empty_global = tmp_path / "global"
    empty_global.mkdir()

    assert write_project_readme(project, "Atlas", "Maps.", global_dir=str(empty_global))
    text = (project / "README.md").read_text(encoding="utf-8")
    assert text.startswith("# Atlas\n\nMaps.\n")
    assert "{{" not in text


def test_write_prefers_global_projects_then_project(tmp_path):
    project = tmp_path / "proj"
    project.mkdir()
    global_dir = tmp_path / "global"
    (global_dir / "project").mkdir(parents=True)
    (global_dir / "project" / "README.md").write_text("project {{ PROJECT_NAME }}", encoding="utf-8")

    write_project_readme(project, "A", "", global_dir=str(global_dir), overwrite=True)
    assert (project / "README.md").read_text(encoding="utf-8") == "project A"

    (global_dir / "projects").mkdir()
    (global_dir / "projects" / "README.md").write_text("projects {{ PROJECT_NAME }}", encoding="utf-8")
    write_project_readme(project, "A", "", global_dir=str(global_dir), overwrite=True)
    assert (project / "README.md").read_text(encoding="utf-8") == "projects A"


def test_write_keeps_existing_readme_unless_overwrite(tmp_path):
    project = tmp_path / "proj"
    project.mkdir()
    (project / "README.md").write_text("mine", encoding="utf-8")

    assert not write_project_readme(project, "A", "", global_dir=str(tmp_path / "none"))
    assert (project / "README.md").read_text(encoding="utf-8") == "mine"
