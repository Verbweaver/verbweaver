// What kind of file a path is, for showing it in the Viewer (#189)
import { mimeForPath } from './imageThumbnails'

const TEXT_EXTS = new Set(['txt', 'text', 'json', 'csv', 'tsv', 'yaml', 'yml', 'xml', 'log', 'ini', 'toml', 'css', 'js', 'ts', 'html', 'htm', 'tex', 'bib', 'rtf'])

export type FileKind = 'markdown' | 'image' | 'pdf' | 'text' | 'other'

export function fileKind(path: string): FileKind {
  const ext = (path.split('.').pop() || '').toLowerCase()
  if (ext === 'md') return 'markdown'
  if (mimeForPath(path).startsWith('image/')) return 'image'
  if (ext === 'pdf') return 'pdf'
  if (TEXT_EXTS.has(ext)) return 'text'
  return 'other'
}

/** Files the Editor can usefully open */
export const isEditableText = (path: string) => ['markdown', 'text'].includes(fileKind(path))
