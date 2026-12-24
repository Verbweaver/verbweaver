// Lightweight tests for the details-block helpers (#177). Run manually by importing and calling runFrontMatterTests() in dev.
import {
  readPageDetails, setPageDetail, removePageDetail, renamePageDetail,
  parseDetailValue, formatDetailValue, detailNameProblem, collectDetailNames, canonicalDetailName,
  isSimpleList, splitListInput, isManagedDetail,
  detailsHaveConflict, parseMarkdownWithFrontMatter, stringifyMarkdownWithFrontMatter,
} from './frontMatter'

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message)
}

const PAGE = '---\nid: n1\ntitle: One\nchapter: 3\n---\nBody $chapter$\n\n  indented\n'
const BODY = 'Body $chapter$\n\n  indented\n'

export function runFrontMatterTests(): string {
  // Reading
  const r = readPageDetails(PAGE)
  assert(!r.invalid && r.data.chapter === 3 && r.data.title === 'One', 'Reads details')
  assert(Object.keys(readPageDetails('no block').data).length === 0, 'No block means no details')
  assert(readPageDetails('---\n: : bad\n---\nx').invalid, 'Bad YAML is flagged')
  assert(readPageDetails('---\n- a\n- b\n---\nx').invalid, 'A list instead of fields is flagged')
  assert(!readPageDetails('---\n---\nx').invalid, 'An empty block is fine')

  // Setting keeps order and the body byte-for-byte
  const set = setPageDetail(PAGE, 'chapter', 4)
  assert(set === '---\nid: n1\ntitle: One\nchapter: 4\n---\n' + BODY, `Set keeps order and body: ${JSON.stringify(set)}`)
  const added = setPageDetail(PAGE, 'mood', 'grim')
  assert(added.endsWith('chapter: 3\nmood: grim\n---\n' + BODY), 'New details go last')
  const fresh = setPageDetail('Just text\n', 'chapter', 1)
  assert(fresh === '---\nchapter: 1\n---\nJust text\n', `Adds a block when missing: ${JSON.stringify(fresh)}`)

  // Rename keeps the place; remove drops only that field
  const renamed = renamePageDetail(PAGE, 'title', 'name')
  assert(renamed.startsWith('---\nid: n1\nname: One\nchapter: 3\n---\n'), `Rename keeps place: ${JSON.stringify(renamed)}`)
  const removed = removePageDetail(PAGE, 'chapter')
  assert(removed === '---\nid: n1\ntitle: One\n---\n' + BODY, 'Remove drops the field')
  const emptied = removePageDetail('---\nchapter: 1\n---\nx', 'chapter')
  assert(emptied === '---\n---\nx', `Removing the last field leaves an empty block: ${JSON.stringify(emptied)}`)

  // Line endings, BOM, leading blank lines
  const crlf = PAGE.replace(/\n/g, '\r\n')
  const crlfSet = setPageDetail(crlf, 'chapter', 5)
  assert(crlfSet === '---\r\nid: n1\r\ntitle: One\r\nchapter: 5\r\n---\r\n' + BODY.replace(/\n/g, '\r\n'), 'CRLF pages stay CRLF')
  const bom = '﻿' + PAGE
  assert(setPageDetail(bom, 'chapter', 6).startsWith('﻿---\nid: n1'), 'A BOM is kept')
  assert(setPageDetail('﻿text', 'a', 1) === '﻿---\na: 1\n---\ntext', 'A BOM stays first when adding a block')

  // Invalid blocks are never rewritten
  const bad = '---\n: : bad\n---\nx'
  assert(setPageDetail(bad, 'a', 1) === bad, 'Bad YAML is left alone')

  // Values
  assert(parseDetailValue('3') === 3 && parseDetailValue('-1.5') === -1.5, 'Numbers stay numbers')
  assert(parseDetailValue('007') === '007', 'Leading zeros stay text')
  assert(parseDetailValue('true') === true && parseDetailValue('false') === false, 'true/false become yes/no values')
  assert(parseDetailValue('Chapter 3') === 'Chapter 3', 'Other text stays text')
  assert(formatDetailValue(3) === '3' && formatDetailValue(true) === 'true' && formatDetailValue(null) === '', 'Values show as text')
  assert(formatDetailValue(['a']) === null && formatDetailValue({ a: 1 }) === null, 'Lists and groups are not shown inline')
  // Text that looks like a number round-trips as text
  const quoted = setPageDetail('x', 'code', '42 ')
  assert(readPageDetails(quoted).data.code === '42 ', 'Text values are quoted when needed')

  // Names
  assert(detailNameProblem('chapter', ['title']) === null, 'A new name is fine')
  assert(detailNameProblem('', []) !== null, 'Empty names are refused')
  assert(detailNameProblem('my chapter', []) !== null, 'Spaces are refused')
  assert(detailNameProblem('task', []) !== null && detailNameProblem('id', []) !== null, 'Built-in names are refused')
  assert(detailNameProblem('chapter', ['chapter']) !== null, 'Duplicates are refused')
  assert(detailNameProblem('chapter', ['chapter'], 'chapter') === null, 'Keeping the same name is fine')

  // Lists
  assert(isSimpleList(['a', 2, true]) && isSimpleList([]), 'Plain lists can be edited')
  assert(!isSimpleList([{ a: 1 }]) && !isSimpleList([['a']]) && !isSimpleList('a'), 'Lists of groups cannot')
  assert(JSON.stringify(splitListInput(' a, b ,,c\nd ')) === '["a","b","c","d"]', 'Typed items split on commas and lines')
  const listed = setPageDetail('x', 'cast', ['Mira', 'Rowan'])
  assert(listed === '---\ncast:\n  - Mira\n  - Rowan\n---\nx', `Lists are written as YAML lists: ${JSON.stringify(listed)}`)
  assert(JSON.stringify(readPageDetails(listed).data.cast) === '["Mira","Rowan"]', 'Lists read back')
  assert(detailNameProblem('tags', [], undefined, { asList: true }) === null, 'tags can be added as a list')
  assert(detailNameProblem('tags', []) !== null, 'tags cannot be added as text')
  assert(detailNameProblem('tags', ['chapter'], 'chapter') !== null, 'Nothing can be renamed to tags')

  // Task details are managed by Tasks
  for (const k of ['priority', 'assignee', 'dueDate', 'startDate', 'levelOfEffort', 'task', 'id']) {
    assert(isManagedDetail(k), `${k} is hidden from the Details bar`)
  }
  assert(!isManagedDetail('tags') && !isManagedDetail('chapter'), 'tags and own details are shown')
  assert((detailNameProblem('priority', []) || '').includes('Tasks'), 'priority points to Tasks')

  // Suggestions
  const names = collectDetailNames([{ id: 'a', chapter: 1, mood: 'x', priority: 'high', tags: [] }, { Chapter: 2, chapter: 3, task: {} }, undefined])
  assert(JSON.stringify(names) === JSON.stringify(['chapter', 'mood']), `Suggestions: ${JSON.stringify(names)}`)
  assert(canonicalDetailName('CHAPTER', names) === 'chapter', 'Typed names match the existing spelling')
  assert(canonicalDetailName('scene', names) === 'scene', 'New names are kept')

  // Node store helpers still round-trip
  // Merge conflicts (#245)
  assert(detailsHaveConflict('---\nid: n1\n<<<<<<< HEAD\ntitle: A\n=======\ntitle: B\n>>>>>>> x\n---\nBody\n'), 'Conflict in details')
  assert(!detailsHaveConflict('---\nid: n1\n---\n<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> x\n'), 'Conflict only in the body')

  const parsed = parseMarkdownWithFrontMatter(PAGE)
  assert(parsed.metadata.chapter === 3 && parsed.content === BODY, 'Node store parse')
  assert(stringifyMarkdownWithFrontMatter(parsed.metadata, parsed.content) === PAGE, 'Node store stringify')

  return 'frontMatter: all tests passed'
}
