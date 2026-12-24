// Colours for added and removed lines, shared by the list of differences and its guide. Defined in
// index.css because Monaco drops characters such as "/" from class names, which breaks Tailwind's.
export const ADDED_LINE_CLASS = 'diff-line-added'
export const REMOVED_LINE_CLASS = 'diff-line-removed'

/** The added and removed lines (1-based) of a Git diff, leaving out its "+++" and "---" headers. */
export function changedLines(diff: string): Array<{ line: number; kind: 'added' | 'removed' }> {
  const result: Array<{ line: number; kind: 'added' | 'removed' }> = []
  let inChanges = false
  diff.split('\n').forEach((text, i) => {
    if (text.startsWith('diff --git ')) inChanges = false
    else if (text.startsWith('@@')) inChanges = true
    else if (inChanges && text.startsWith('+')) result.push({ line: i + 1, kind: 'added' })
    else if (inChanges && text.startsWith('-')) result.push({ line: i + 1, kind: 'removed' })
  })
  return result
}
