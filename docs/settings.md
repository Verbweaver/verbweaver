# Settings

Settings is where you adjust how Verbweaver looks and behaves. Pick a section from the list on the left. Most changes take effect straight away.

## Profile

Shows who you're signed in as.

![Settings, Profile: your details and, in the desktop app, Data Locations](images/settings-profile.png)

<!-- only: desktop -->
**Data Locations** lets you choose where Verbweaver keeps its information and your project folders. Leave a box empty to use the default shown in it. After you click **Save**, a message asks you to restart Verbweaver. Click **Restart now** to use the new locations straight away. Most people never need to change these.
<!-- /only -->

## Appearance

Choose a **Theme**: Light, Dark, High Contrast, Colorblind Friendly, or Custom. The change applies immediately.

![Settings, Appearance: the Theme choice and the list of theme colours](images/settings-appearance.png)

To make your own colour scheme:

1. Edit the colour values in the list. The swatch next to each one shows the colour.
2. Click **Save as Custom**.
3. Use **Export Theme** to save the current theme's colours to a file, and **Import Theme** to load one, for example a theme shared by a colleague. Export works for any theme, so you can also start from Dark or Light and share your changes.

<!-- only: web -->
## Security

Set up **passkeys**, which let you sign in with your fingerprint, face, or device PIN instead of a password.

- Click **Add New Passkey** and follow your device's prompts.
- To remove a passkey you no longer use, click its bin icon.
<!-- /only -->

## Project

Settings for the project you have open.

![Settings, Project: task statuses, default template and compiler templates](images/settings-project.png)

- **Manage Statuses:** sets up the task columns, such as To Do and Done. This is the same as **Manage Columns** on the [Tasks](tasks.md) page.
- **Automatically git commit when Task details change:** saves a version of your project every time you edit a task, so you never lose a change. See [Version Control](version-control.md).
- **Default Template:** the starting layout used when you create a new page or task.
- **Re-seed templates into this project:** replaces this project's templates with fresh copies of the ones in [Templates](#templates). Any changes you've made to the project's templates will be overwritten. If the project has no `README.md`, it adds a fresh one; an existing `README.md` is left as it is.
- **Compiler Default Templates:** the layout used for each export format when you don't pick one on the [Compiler](compiler.md) page. Click **Save Compiler Settings** after changing these.

## Collaboration

Keeps your project in sync with an online copy when you work with others or on several computers.

![Settings, Collaboration: automatic pull and push options](images/settings-collaboration.png)

- **Automatic Pull:** regularly brings in changes made elsewhere. If they clash with yours, nothing changes and a notification takes you to choose what to keep. Automatic pull and push wait until you do.
- **Automatic Push:** regularly sends your saved versions to the online copy.

Tick either one, choose how often (in seconds, minutes, or hours), then click **Save Collaboration Settings**. See [Version Control](version-control.md) for more about pulling and pushing.

## Templates

Templates are the starting layouts given to every **new** project. Existing projects keep their own copies; to update a project, use **Re-seed templates into this project** in [Project](#project).

![Settings, Templates: the templates folder and the list of template files](images/settings-templates.png)

- Click a file in the **Files** list to open it, make your changes, then click **Save**.
<!-- only: desktop -->
- To add a template of your own, use **Create template** in the [Editor](editor.md#files) and tick **Also use in new projects**. See [Templates](templates.md).
- The **Folder** bar shows where templates are kept. **Open** shows the folder, and **Choose Folder** picks a different one.
- Your changes are kept. When a new version of Verbweaver improves a template, you get the new version only if you haven't changed that template.
- **Restore Default** puts back Verbweaver's version of the open template. **Restore All Defaults** lists every template you've changed and puts back Verbweaver's versions of them all. Either way, you're asked first.
<!-- /only -->
<!-- only: web -->
- Only administrators can change templates.
<!-- /only -->

Advanced: [Compiler Template System](compiler-template-system.md) explains how export templates work.

## Dependencies

<!-- only: desktop -->
This checks that the programs Verbweaver uses to export documents are working. Both come with Verbweaver:

- **Pandoc**, used for all export formats and previews;
- a **PDF engine**, used for exporting to PDF.

![Settings, Dependencies: Pandoc and the PDF engine, both installed](images/settings-dependencies.png)

If something is missing, click its **Install** button to open its download page, and install it. Then click **Check Again**. See [Export Tools](dependency-checker.md).

Below that, **Fonts** lists the fonts you can use in exported documents, each shown in its own style.
<!-- /only -->
<!-- only: web -->
**Fonts** lists the fonts on the server that you can use in exported documents, each shown in its own style.
<!-- /only -->

Type in the search box to find one. After you install a new font, click **Refresh**. See [Fonts](fonts.md).

<!-- only: desktop -->
## Console Log

Verbweaver runs a background service that does the work behind the scenes, such as saving, previews and exports. **Console Log** shows its most recent messages. Errors are shown in red.

If something goes wrong, for example a button shows "Request failed", the reason is usually here:

1. Open **Console Log** right after the problem happens.
2. Click **Save to file…** and attach the file to your bug report. Or click **Copy** and paste it into the report.

**Clear** empties this view so you can start fresh before trying again. **Open log folder** shows the saved log file, which keeps earlier messages too, even after Verbweaver closes.
<!-- /only -->
