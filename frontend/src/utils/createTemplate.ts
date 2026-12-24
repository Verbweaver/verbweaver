// Builds the files for new Node and Compiler templates (#237). No file access here:
// components/templates/CreateTemplateDialog.tsx reads and writes them.
import { readPageDetails, updatePageDetails } from './frontMatter'

export const NODE_TEMPLATES_DIR = 'templates/nodes'
export const COMPILER_TEMPLATES_DIR = 'templates/compiler'

export const COMPILER_TEMPLATE_FORMATS = [
  { id: 'pdf', name: 'PDF' },
  { id: 'docx', name: 'Word' },
  { id: 'html', name: 'HTML' },
  { id: 'epub', name: 'EPUB' },
  { id: 'odt', name: 'OpenDocument' },
  { id: 'markdown', name: 'Markdown' },
] as const

/** The smallest useful Compiler template: the document's title, then every page. */
export const MINIMAL_COMPILER_TEMPLATE = `---
title: $title$
author: $author$
date: $date$
---

# $title$

$for(nodes)$
## $nodes.title$

$nodes.content$

$endfor$
`

export type TemplateKind = 'node' | 'compiler'

/** Which kind of template belongs in a folder of the Files list, or null outside templates/. */
export function templateKindForFolder(folder: string): { kind: TemplateKind; format?: string } | null {
  const [root, sub, format] = folder.split('/')
  if (root !== 'templates') return null
  if (sub !== 'compiler') return { kind: 'node' }
  return { kind: 'compiler', format: COMPILER_TEMPLATE_FORMATS.find(f => f.id === format)?.id }
}

/** A typed file name without spaces around it or its .md ending. */
export const cleanFileName = (input: string) => input.trim().replace(/\.md$/i, '').trim()

/** Why a file name can't be used, or null when it's fine. The rules suit Windows, macOS and Linux. */
export function fileNameProblem(input: string): string | null {
  const name = cleanFileName(input)
  if (!name) return 'Enter a name.'
  // eslint-disable-next-line no-control-regex
  if (/[<>:"/\\|?*#%{}\u0000-\u001f]/.test(name)) return 'The name can\'t contain any of < > : " / \\ | ? * # % { }'
  if (/^\.|\.$/.test(name)) return 'The name can\'t start or end with a dot.'
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) return 'Windows doesn\'t allow that name.'
  return null
}

// Belong to one page, not to every page made from a template
const PAGE_ONLY_DETAILS = [
  'id', 'created', 'modified', 'links', 'position', 'locked', 'linkLabel', 'attachments',
  'status', 'assignee', 'dueDate', 'startDate', 'completedDate', 'levelOfEffort', 'estimatedHours', 'actualHours',
]

/** An existing page as the start of a template: its text and details, without what belongs to that page alone. */
export function templateTextFromPage(text: string): string {
  if (Object.keys(readPageDetails(text).data).length === 0) return text
  return updatePageDetails(text, (data) => {
    for (const key of PAGE_ONLY_DETAILS) delete data[key]
    if (data.task && typeof data.task === 'object') {
      const { priority, tracked } = data.task as Record<string, unknown>
      data.task = {
        status: 'todo',
        ...(priority !== undefined && { priority }),
        ...(tracked !== undefined && { tracked }),
      }
    } else {
      delete data.task
    }
    return data
  })
}

/** The finished Node template: `text` with its name and description filled in, listed first. */
export function finishNodeTemplate(text: string, name: string, description: string): string {
  return updatePageDetails(text, ({ type, ...rest }) => {
    delete rest.title
    delete rest.description
    return {
      title: name,
      type: type || 'node',
      ...(description.trim() && { description: description.trim() }),
      ...rest,
    }
  })
}

export interface TemplateFile { path: string; content: string }

/**
 * The files of a new Compiler template. With several formats, the first holds the text and the
 * others include it (as Verbweaver's own templates do), so there is only one file to edit.
 */
export function compilerTemplateFiles(name: string, formats: string[], text: string): TemplateFile[] {
  return formats.map((format, i) => ({
    path: `${COMPILER_TEMPLATES_DIR}/${format}/${name}.md`,
    content: i === 0 ? text : `{% include_relative ../${formats[0]}/${name}.md %}\n`,
  }))
}
