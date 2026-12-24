# Editor

The Editor is where you write. Each page is a Markdown file: plain text with a few symbols for formatting, such as `**bold**`. The list of files is on the left, and the page you're editing is on the right.

To read through your project without the editing tools, use the [Viewer](viewer.md).

![The Editor: project files on the left and a chapter open for editing, with its links listed below](images/editor.png)

## Files

Each page you open gets its own tab along the top. Clicking **Editor** in the sidebar opens your project's `README.md`, or an empty Editor tab if there isn't one; the next page you open replaces the empty tab.

The **Files** list shows your project's folders and pages. Click a page to open it. Click the arrow next to a folder, or double-click its name, to open or close the folder. Click its name once to select it. The list remembers which folders you opened, even after you switch views or restart. Select a folder, or a file in it, then use the buttons at the top of the list to:

- **Create** (the **+** button) in the folder:
  - In `nodes`, or with nothing selected, add a new page. Start it from a template, or choose **Blank file**.
  - In `templates`, make a new template.
  - Anywhere else, add a blank file.
- **Create template**: make your own starting point for pages, or your own layout for exported documents. See [Templates](templates.md).
- **Create folder in** the folder.
- **Rename** the selected page or folder.
- **Upload file(s)**, such as images or PDFs. They're stored in the project's `uploads` folder.
- **Find in Files**: search the text of every page.
- **Refresh files**: reload the list. You rarely need it: changes made outside Verbweaver, for example in another editor or by syncing, show up on their own within a moment.

## The toolbar

Above the page:

- **Create link** (**Ctrl+Shift+L**): connect this page to another one. Links show up in the [Graph](graph-view.md) and in the list below the page. **Remove link(s)** takes them away.
- **See Task**: open this page's task details. **Task On / Task Off** chooses whether the page appears in [Tasks](tasks.md).
- **Toggle preview** (the eye icon, or **Ctrl+P**): see the page formatted, as it will look when exported. **Hide Metadata** hides the details block at the top. To fold a large table away, click the line above it (for example **Table (12 rows)**); click again to open it. Verbweaver remembers which tables you folded on each page. Exported documents always show every table in full. Tables written as HTML can't be folded. To copy from the preview, select some text and right-click it; the choices are the same as in the [Viewer](viewer.md#copying-text). Blocks of code have a copy button too.
- **Attach files**: add files, such as images, to this page.
- **Insert image**: pick one or more pictures to put in the page where your cursor is. See [Images](#images).
- **Save** (**Ctrl+S**).
- Make the text smaller or larger, **Duplicate file**, **Close file** (closes its tab), or **Delete node**.

On a Mac, use **⌘** instead of **Ctrl**.

If the open page changes outside Verbweaver, the Editor shows the new version. If you have unsaved changes on that page, Verbweaver keeps them and shows a bar above the page. Choose **Reload from disk** to drop your changes and see the new version, or **Keep my edits** to hide the bar. Saving keeps your version and replaces the one on disk.

If you have unsaved changes, save them before you add or remove links or attachments, or switch the task on or off. Until you save, those buttons are greyed out.

## Links and attachments

Above the page is **Details**, where you can add your own details without editing the block at the top (see [Your own details](#your-own-details)). Below the page are two lists you can open and close: **Links** shows the pages this one is linked to, and **Attachments** shows the files attached to it. The lists stay visible when **Hide Metadata** is on.

When you attach a file that's already in the project's `uploads` folder, Verbweaver uses that file instead of making a copy.

For each attached file you can:

<!-- only: desktop -->
- **Open File** in its usual app.
- **Show in Folder** to find it on your computer.
<!-- /only -->
- **Unattach** it from this page. The file stays in the `uploads` folder.
<!-- only: desktop -->
- **Delete File** to remove it from your computer. If other pages have the same file attached, Verbweaver tells you which ones and removes it from them too.
<!-- /only -->

## Formatting your writing

Verbweaver uses [Pandoc Markdown](https://pandoc.org/MANUAL.html#pandocs-markdown). The basics:

```markdown
# Chapter title
## Section
### Subsection

*italic*  **bold**  ~~strikethrough~~

- A list item
- Another item
  - An item inside it

1. First step
2. Second step

| Column A | Column B |
|----------|----------|
| A1       | B1       |
```

Leave a blank line before a list. Without one, it runs into the paragraph above.

**Ctrl+B** makes the selected text bold, **Ctrl+I** makes it italic, and **Ctrl+K** inserts a link.

### Fonts

To put some words in a different font, wrap them in square brackets and name the font:

```markdown
She wrote [Dear Sir,]{font="Comfortaa"} at the top of the letter.
```

To change the font of whole paragraphs, put them between two `:::` lines:

```markdown
::: {font="Caladea"}
This paragraph is in Caladea.

So is this one.
:::
```

The font shows up when you export to PDF, HTML, EPUB, Word or OpenDocument. The Editor itself keeps its usual font. Use the font's name exactly as it appears in **Settings → Dependencies → Fonts**. See [Fonts](fonts.md) for installing new fonts.

### Hidden notes

To keep notes in a page without them appearing in your finished document, put them between a `::: hidden` line and a `:::` line:

```markdown
::: hidden
Remember to check this date with the archive.
:::
```

You still see hidden notes in the Editor. In the preview they're faded and labelled **Hidden from compiled documents**. The Compiler leaves them out of every export format.

### Tabbed tables

To show several tables in the space of one, put them in tabs. Start with a `::: tabs` line, give each tab a heading, and end with a `:::` line:

```markdown
::: tabs
## Characters

| Name | Role |
|------|------|
| Ada  | Hero |

## Places

| Place   | Region |
|---------|--------|
| Harbour | Coast  |
:::
```

Each heading becomes a tab, and each tab can hold its own table, text or pictures. Click a tab in the preview to switch to it. Verbweaver remembers which tab you last opened on each page.

Tabs also work in HTML exports. Other formats, like PDF or Word, show each tab's contents one after another, with the tab's name in bold above them.

## Linking to other pages

The easiest way to connect pages is **Create link**. You can also write a link in the text:

```markdown
[Previous chapter](../chapter-1.md)
[The hero](/nodes/characters/hero.md)
[The final battle](chapter-10.md#the-final-battle)
```

- A path without a leading `/` starts from the current page's folder; `..` means "the folder above".
- A path starting with `/` starts from the project's main folder.
- `#` and a heading jumps to that heading. Write the heading in lower case with hyphens for spaces: `# The Final Battle` becomes `#the-final-battle`.

**Ctrl+Click** a link in the Editor to open the page it points to; if you have unsaved changes, Verbweaver asks first. In the preview, just click it.

## Images

To put a picture in a page, do one of these:

- Paste it (**Ctrl+V**), for example a screenshot you just copied.
- Drag the picture file from your computer onto the page.
- Click **Insert image** in the toolbar and choose a picture.

Verbweaver saves a copy in the project's `uploads` folder and adds a line like this where your cursor is (or where you dropped the picture):

```markdown
![village-map](uploads/village-map.png)
```

The text between the square brackets describes the picture; change it to whatever you like. A small preview of the picture shows under the line while you edit. The picture also shows in the preview and in exported documents. Pasted screenshots get names like `pasted-20261130-142501.png`. If a file with the same name is already there, Verbweaver adds a number, such as `village-map (1).png`.

You can also link to a picture that's already in your project. For pictures, `uploads/...` (with or without a `/` in front) starts from the project's main folder, so the same line works on every page.

Attaching a file (see above) only lists it with the page. To show an image in the text, put it in as above. In the Compiler, **Embed uploaded files** adds a page's attached images at the end of that page.

## Maths

Write formulas between dollar signs. They show in the preview and in exported documents.

```markdown
Inline: the mass-energy relation is $E = mc^2$.

On its own line:
$$
\sum_{i=1}^n i = \frac{n(n+1)}{2}
$$
```

Formulas inside code (between backticks) aren't formatted. Exporting to PDF works without installing anything else.

## The details block

Every page can start with a block of details between two `---` lines. Verbweaver uses it to store the page's title, links, tags and task information, and you can add your own details, such as a chapter number.

```yaml
---
id: node-123
title: Chapter 1
tags: [draft]
links:
  - node-abc
  - nodes/Characters/Alice.md
chapter: 1
task:
  tracked: true
---
```

- `title`: the name shown in the Graph and in lists.
- `links`: other pages this one links to, by their ID or by their path in the project (`.md` can be left off). **Create link** fills this in for you.
- `task.tracked`: whether the page appears in Tasks. **Task On / Task Off** changes it.

Keep the `id` line as it is; Verbweaver uses it to keep links working when pages move.

### Your own details

You can give a page your own details, such as a chapter number or how tense a scene is. Open **Details** above the page text to see them:

- **Add**: type a name (for example `chapter`) and a value (for example `1`), then click **Add**. As you type a name, Verbweaver suggests names you've already used on other pages, so `chapter` doesn't become `Chapter` on some.
- **Change** a value or a name by typing over it. A name changes when you click away or press **Enter**.
- **Remove** a detail with the **×** next to it.
- **Lists**, such as `tags` or a list of characters in a scene: each item shows on its own. Type in the box after the items and press **Enter** (or type a comma) to add one, and click an item's **×** to remove it. To start a new list, tick **List** before clicking **Add**, and separate the items with commas.

Whole numbers, decimals and `true` / `false` are saved as numbers and yes/no values, so the Progression chart can plot them. Anything else is saved as text. Changes count as unsaved edits until you save the page.

Details that Verbweaver manages itself, such as `id`, `links` and `task`, aren't shown. Task details, such as priority, assignee and due dates, are set in [Tasks](tasks.md), which only offers the choices Tasks understands. Details with more than one level are edited in the text.

Your details can be used in several places:

- Write `$chapter$` anywhere in the page and the preview shows its value. A list shows as its items separated by commas. `$if(chapter)$...$endif$` shows the text in between only when the page has that detail, and `$if(draft)$Draft$else$Final$endif$` picks one text or the other. These work as they do in the [Compiler](compiler-template-system.md).
- The [Progression](graph-view.md#progression) chart can plot a detail across your pages.
- [Compiler templates](compiler-template-system.md#making-node-data-available-to-templates) can print it in an exported document, for example `$nodes.metadata.chapter$`.

You can also type details straight into the block at the top of the page, one per line as `name: value`.
