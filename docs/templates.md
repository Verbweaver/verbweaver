# Templates

Templates save you from setting up the same thing twice. There are two kinds:

- A **Node template** is a starting point for new pages, such as a character sheet or a meeting note.
- A **Compiler template** is the layout of an exported document, such as a manuscript or a report.

To make one, open the [Editor](editor.md) and click **Create template** above the **Files** list. The [Compiler](compiler.md) has a **Create template** button too, next to its list of templates.

<!-- only: desktop -->
Tick **Also use in new projects** to add a copy to the templates that every new project starts with. You can change those later in [Settings](settings.md#templates).
<!-- /only -->

## Node templates

1. Click **Create template** and choose **Node template**.
2. Type a name, such as `Character`.
3. Under **Start from**, choose **Blank**, another template, or a page you've already written.
4. Under **Default details**, add the details every new page should have, such as `chapter` or `setting`. Leave a value empty if you'll fill it in on each page.
5. Click **Create**. The template opens in the Editor, where you can add headings and text.

If you start from a page, its text and details are copied. Its links, attached files, dates and the person it's assigned to are left out.

To use the template, select a folder in the **Files** list, click **+**, and pick the template.

Two words are filled in when you make a page from a template:

| Write this | You get |
|---|---|
| `{title}` | The name you gave the page |
| `{description}` | The page's description |

## Compiler templates

This section covers the basics. For full details, see [Compiler Template System](compiler-template-system.md).

1. Click **Create template** and choose **Compiler template**.
2. Type a name, such as `Manuscript`.
3. Tick the formats you'll export to. They all share one file, so you only edit it once.
4. Under **Start from**, choose a template to copy, or **Minimal**.
5. Click **Create**. The template opens in the Editor with this guide beside it.

When you've saved it, open the [Compiler](compiler.md), choose the format, and pick your template.

### How a template works

A template is ordinary text with **placeholders**: words between dollar signs that are swapped for your own text when you export. Every placeholder needs a `$` on both sides.

### A small example

```markdown
---
title: $title$
author: $author$
date: $date$
---

# $title$

$for(nodes)$
## $nodes.title$

$nodes.content$

$endfor$
```

This prints the document's title, then each page you chose with its title as a heading.

The block between the `---` lines holds settings for the whole document. Keep it at the very top.

### The document

| Placeholder | What it prints |
|---|---|
| `$title$` | The title you type in the Compiler |
| `$author$` | The author you type in the Compiler |
| `$date$` | Today's date |
| `$toc$` | A table of contents, if you ticked it |

### Your pages

Everything between `$for(nodes)$` and `$endfor$` is repeated for each page. Inside it you can use:

| Placeholder | What it prints |
|---|---|
| `$nodes.title$` | The page's title |
| `$nodes.content$` | The page's text |
| `$nodes.metadata.chapter$` | The page's `chapter` detail. Use any detail's name. |
| `$nodes.attachments$` | A list of the page's attached files |

### Leave something out when it's empty

Put it between `$if(...)$` and `$endif$`:

```markdown
$if(author)$
By $author$
$endif$
```

### Add your own fields

Write a placeholder with a new name, such as `$subtitle$`, and the Compiler asks you for it before you export.

To give it a label or a list of choices, describe it in the block at the top:

```yaml
variables:
  subtitle:
    type: string
    label: Subtitle
  status:
    type: string
    label: Status
    enum: [Draft, Final]
```

### Page size, spacing and fonts

For PDF and HTML, add any of these to the block at the top:

```yaml
papersize: a4
fontsize: 11pt
geometry: margin=2.5cm
linestretch: 1.2
```

`papersize` is for PDF only. The **Layout** choices in the Compiler replace these. For fonts, see [Fonts](fonts.md).

### If something goes wrong

The panel beside the template lists mistakes each time you save. The usual ones are:

- **A missing `$`.** Every placeholder needs one on each side.
- **A missing ending.** Each `$for(...)$` needs an `$endfor$`, and each `$if(...)$` needs an `$endif$`.
- **An empty space where a detail should be.** Check that the name matches the one on the page, including capital letters.

For tables, calculated values and everything else templates can do, see [Compiler Template System](compiler-template-system.md).
