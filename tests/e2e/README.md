# Desktop app tests (Playwright)

End-to-end tests that drive the Verbweaver desktop app with [Playwright](https://playwright.dev/docs/api/class-electron). They cover the Compiler page (`compiler.spec.mjs`): every export format, the variable forms (text, checkboxes, menus, Import CSV, tables, per-node values), the options and Layout settings, default templates, error messages, Save/Load Configuration, and the Select Files and File Order panels (Select All/Expand All/Clear All with closed folders, sorting by date and size, Move to Top/Bottom/#). `graph.spec.mjs` covers the Graph view: saved folder positions, sub-view switching, shortcuts, right-click menus, delete confirmations, the Group layout, groups with several filters, the Path starts with filter, themed zoom controls, and Save Image. `tasks.spec.mjs` covers the Tasks view: Create Task fields, editing older tasks, dragging tasks onto Unscheduled (To-Do and Calendar), and task settings that must not reset each other. `settings.spec.mjs` covers Settings: theme Export/Import/Save as Custom and colour swatches, the Data Locations defaults and restart prompt, and Templates (edits kept, Restore Default and Restore All Defaults, new projects and Re-seed using the global templates), and the Console Log (earlier and live backend output, Save to file, Clear, and the log file in the profile). `tabs.spec.mjs` covers the tab bar: tabs remember the Help page (and how far down it you scrolled) and Settings sub-page, Editor tabs keeping the cursor place (#169), empty Editor tabs, two Graph tabs, closing tabs, keyboard use, one tab per file, switching projects, the Files list buttons staying in place as folders are opened (#231), and a folder's name selecting it while its arrow opens it (#248). `open-project.spec.mjs` covers opening projects (#235): a cloned project keeps its history and templates, a folder that is not a project is only set up if you agree, and new projects get one commit. `templates.spec.mjs` covers making files and templates in the Editor (#236, #237): where the + button puts them, never replacing a file, Node templates from a blank, a template or a page, Compiler templates shared by several formats and exported, copies for new projects, and the guide beside a Compiler template. `version-control-sync.spec.mjs` covers Version Control with an online copy (#245, #246), using local bare repositories: noticing new versions, combining both sides, choosing between versions or editing by hand, clear messages for failed pulls and pushes, conflicts outside the project folder, automatic pull and push, and the notices in the Editor and Viewer. `version-control-commit.spec.mjs` covers choosing what to commit (#247): Select All, files that disappear, moved pages, hundreds of files, names with special characters, and seeing what changed, with its guide. `viewer.spec.mjs` covers the Viewer (#189): pages shown as their preview, list numbers and bullets (also in the Editor's preview and Tasks), pictures, PDFs, text files and other uploads, view-only Details, Links and Attachments, a file list with no editing buttons and whose buttons stay in place (#231), folders opened by their arrow (#248), following links, Open in Editor / Open in Tasks, and the right-click copy choices for selected text and the copy button on code blocks (#233), also in the Editor's preview.

```bash
npm run test:e2e                          # from the repo root
npm run test:e2e -- -g "Save Configuration"   # one test
```

Prerequisites:
- `npm ci` and `npm run build:shared`;
- a backend venv in `.venv` or `backend/.venv`;
- `pandoc`, and for PDF a PDF engine and `pdftotext`, on your PATH.

The tests build the desktop main process, start the frontend dev server unless one is already on port 3000, and launch the app with a throwaway profile and project. The Compiler tests build theirs from `tests/compiler/fixture`, and the Graph tests make a fresh one for each test. On Linux the window is hidden.

Environment variables:
- `E2E_PREVIEW=1` serves the built frontend instead of the dev server. Run `npm run build:frontend` first.
- `E2E_SKIP_BUILD=1` skips building the desktop main process.

## In CI

`.github/workflows/e2e.yml` runs these tests on pushes to `release-testing`, and on demand from the Actions tab (**E2E (desktop app)** → **Run workflow**). The HTML report and traces are uploaded as an artifact. The faster template tests in `backend/tests` run on every pull request.
