# Compiler

The Compiler (the **Export Document** page) turns pages from your project into one finished document, such as a manuscript, a report, or an e-book. Pick the pages, put them in order, choose a format, and export.

![The Compiler: pages to include on the left, their order in the middle, and export settings on the right](images/compiler.png)

## 1. Choose your pages

In **Select Files** on the left, tick the pages to include. Ticking a folder includes everything inside it.

- **Select All** and **Clear All** help with large projects. They include pages in closed folders too.
- **Expand All** opens every folder, however deep.
- **Filters** narrows the list, for example to pages with a certain tag. To keep only certain folders, type them in **Path starts with**, such as `chapters`. Choose **Exclude** to leave the matching pages out instead, for example your notes folder. Click **+** next to **Filters** to add another filter. A page is shown if it matches any of them, unless an Exclude filter hides it. **Clear** removes them all.

## 2. Put them in order

**File Order** in the middle lists your chosen pages in the order they'll appear in the document.

- Drag a page up or down to move it.
- Use the **Sort** buttons to reorder quickly, for example alphabetically. **By Date Modified** puts the least recently changed page first, and **By File Size** puts the smallest first. (These two appear only in the desktop app, which can read your files' dates and sizes.)
- To sort just some pages, tick them first. They're sorted among the places they already hold.
- To move several pages at once, tick them and click **Move to Top** or **Move to Bottom**. Or type a position in the **#** box and click **Move to #**. They keep their order and stay ticked, so you can move them again.
- Click **X** on a page to leave it out.

## 3. Choose how it looks

On the right:

- **Document Information:** enter the **Title** and **Author**. The title is also used as the file name.
- **Export Format:** pick Markdown, HTML, PDF, Word Document, OpenDocument, or EPUB.
- **Template** (optional): pick a ready-made layout if your project has one for that format. Some templates ask you to fill in extra details, such as a subtitle or a version number.
- **Options:** choose whether to include a table of contents, page details, and attached files such as images.
- **Font** (PDF, HTML, EPUB, Word and OpenDocument): the main font for the whole document. The list shows the fonts Verbweaver can use (see [Fonts](fonts.md#which-fonts-you-have)). If the template names a font, it's chosen for you. **Template default** keeps the template's font. When **Include metadata** is ticked, you can also pick a **Metadata font** for each page's Metadata section. See [Fonts](fonts.md).
- **Layout** (PDF and HTML): choose the page size (PDF only), font size, margins, and line spacing. **Template default** keeps whatever the template sets. Any other choice replaces the template's setting.

Notes you've put between `::: hidden` and `:::` are always left out. See [Hidden notes](editor.md#hidden-notes).

## 4. Export

Click **Compile and Download**.
<!-- only: desktop -->
When it finishes, Verbweaver asks where to save the document.
<!-- /only -->
<!-- only: web -->
When it finishes, the document goes wherever your browser saves downloads.
<!-- /only -->

## Saving your setup

**Save Configuration** stores all your choices in a file. **Load Configuration** brings them back later, which is handy if you export the same document regularly.

## If something is missing

Exporting uses Pandoc and, for PDF, a PDF engine.
<!-- only: desktop -->
Both come with Verbweaver.
<!-- /only -->
<!-- only: web -->
Both run on the server, so ask whoever runs it if one is missing.
<!-- /only -->
If the Compiler shows a **Missing Dependencies** warning, see [Export Tools](dependency-checker.md).

## Learn more

To make your own layout, click **Create template** next to the template list. See [Compiler templates](templates.md#compiler-templates).

Advanced: [Compiler Template System](compiler-template-system.md) covers everything templates can do.
