// Find the Markdown behind text selected in a page's preview (#233). Pandoc's Markdown reader
// can't say which source each part of its HTML came from, so the preview's words are lined up
// with the source's words, and the selection's first and last words give the place.
import { diffArrays } from 'diff'

export interface Word { text: string; start: number; end: number }

export interface RenderedText {
  /** The preview's text, without anything the app added */
  text: string
  words: Word[]
  /** Where the selection starts and ends in `text`; -1 if none of it is there */
  start: number
  end: number
  /** The selection takes in the page's title, which comes from its details block */
  title?: boolean
}

interface Span {
  start: number
  end: number
  /** What the markup is around */
  innerStart: number
  innerEnd: number
  /** Never cut: formulas, and tables once more than one cell is selected */
  whole?: 'always' | 'across-cells'
  /** A code block, and the mark that closes it */
  fence?: string
}

// Longest time to spend lining up a page, in milliseconds
const ALIGN_TIMEOUT = 3000

const WORD_CHAR = '[\\p{L}\\p{N}\\p{M}]'
const HAS_WORD = new RegExp(WORD_CHAR, 'u')
const FRONTMATTER = /^\ufeff?(?:[ \t]*\r?\n)*---[ \t]*\r?\n(?:[^]*?\r?\n)?---[ \t]*(?:\r?\n|$)/
const ENUMERATOR = '\\(?(?:\\d+|[a-zA-Z]|[ivxlcdmIVXLCDM]+|#|@[\\w-]*)[.)]'
const LIST_MARKER = `(?:[-*+]|${ENUMERATOR})[ \\t]+(?:\\[[ xX]\\][ \\t]+)?`
// Quote, heading, list, definition and footnote markers at the start of a line
const LINE_PREFIX = new RegExp(`^[ \\t]*(?:>[ \\t]?)*(?:#{1,6}[ \\t]+|(?:${LIST_MARKER})+|[:~][ \\t]+|\\[\\^[^\\]\\n]+\\]:[ \\t]*)?`)
const ATTRIBUTES = '\\{[ \\t]*(?:[#.=][\\w-]|-[ \\t]*\\}|[\\w-]+=)[^{}\\n]*\\}?'

/** Words (runs of letters and digits, and single emoji) with their places in the text */
export function splitWords(text: string): Word[] {
  const words: Word[] = []
  for (const m of text.matchAll(new RegExp(`${WORD_CHAR}+|\\p{Extended_Pictographic}`, 'gu'))) {
    words.push({ text: m[0], start: m.index, end: m.index + m[0].length })
  }
  return words
}

const blank = (s: string) => s.replace(/[^\n]/g, ' ')

/** Blank out many places at once: doing them one by one is slow on a very long page */
function blankOut(text: string, places: [number, number][]): string {
  let result = ''
  let at = 0
  for (const [start, end] of places.sort((a, b) => a[0] - b[0])) {
    if (end <= at) continue
    const from = Math.max(at, start)
    result += text.slice(at, from) + blank(text.slice(from, end))
    at = end
  }
  return result + text.slice(at)
}

/** The source's markup, and a copy of it, as long, with everything the preview doesn't show blanked out */
function readMarkup(source: string) {
  const spans: Span[] = []
  // `shown` keeps what can appear as words; `plain` also loses code and formulas, so that
  // characters in them aren't taken for markup
  const hidden: [number, number][] = []
  const hide = (start: number, end: number) => { hidden.push([start, end]) }
  const bodyStart = FRONTMATTER.exec(source)?.[0].length ?? 0
  hide(0, bodyStart)

  // Lines: code fences, ::: blocks, and paragraphs (runs of lines with no blank line)
  const blocks: { start: number; end: number }[] = []
  const code: { start: number; end: number }[] = []
  const divs: { start: number; innerStart: number }[] = []
  let fence: { mark: string; start: number; innerStart: number } | null = null
  let block: { start: number; end: number } | null = null
  const endBlock = () => { if (block) blocks.push(block); block = null }
  for (let at = bodyStart; at < source.length;) {
    const newline = source.indexOf('\n', at)
    const next = newline < 0 ? source.length : newline + 1
    const end = newline < 0 ? next : newline
    const line = source.slice(at, end)
    const fenceMark = /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)*(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      const close = fenceMark && fenceMark[1].startsWith(fence.mark) && !fenceMark[2].trim()
      if (close || next >= source.length) {
        spans.push({ start: fence.start, end, innerStart: fence.innerStart, innerEnd: close ? at : end, fence: fence.mark })
        code.push({ start: fence.start, end })
        blocks.push({ start: fence.start, end })
        fence = null
      }
    } else if (fenceMark && !(fenceMark[1][0] === '`' && fenceMark[2].includes('`'))) {
      endBlock()
      fence = { mark: fenceMark[1], start: at, innerStart: next }
      hide(at, end)
    } else if (/^[ \t]*:{3,}/.test(line)) {
      endBlock()
      if (/^[ \t]*:{3,}[ \t]*$/.test(line)) {
        const open = divs.pop()
        if (open) spans.push({ ...open, end, innerEnd: at })
      } else {
        divs.push({ start: at, innerStart: next })
      }
      hide(at, end)
    } else if (!line.trim()) {
      endBlock()
    } else {
      if (block) block.end = end
      else block = { start: at, end }
    }
    at = next
  }
  endBlock()

  // Tables, by their dividing row
  for (const b of blocks) {
    if (code.some(c => c.start === b.start)) continue
    const isTable = source.slice(b.start, b.end).split('\n').some(line =>
      /^[ \t>]*\+(?:[-=:]+\+)+[ \t\r]*$/.test(line)
      || (/^[ \t>]*\|?[ \t]*:?-+:?[ \t]*(?:[|+][ \t]*:?-+:?[ \t]*)*\|?[ \t\r]*$/.test(line) && /[|+]/.test(line))
      || /^[ \t]*-{2,}(?:[ \t]+-{2,})+[ \t\r]*$/.test(line))
    if (isTable) spans.push({ ...b, innerStart: b.start, innerEnd: b.end, whole: 'across-cells' })
  }

  const inCode = (i: number) => code.some(c => i >= c.start && i < c.end)
  let plain = blankOut(source, hidden)
  let covered: [number, number][] = []
  const each = (pattern: RegExp, found: (m: RegExpExecArray, at: number) => void) => {
    for (const m of plain.matchAll(pattern)) {
      if (!inCode(m.index)) found(m as RegExpExecArray, m.index)
    }
    plain = blankOut(plain, covered)
    covered = []
  }
  const cover = (start: number, end: number) => { covered.push([start, end]) }
  plain = blankOut(plain, code.map(c => [c.start, c.end]))

  each(/<!--[^]*?-->/g, (m, at) => { hide(at, at + m[0].length); cover(at, at + m[0].length) })
  // Code in a line, then formulas and $fields$
  each(/(?<![`\\])(`+)(?!`)((?:(?!\n[ \t]*\n)[^])*?[^`])\1(?!`)/g, (m, at) => {
    const end = at + m[0].length
    spans.push({ start: at, end, innerStart: at + m[1].length, innerEnd: end - m[1].length })
    cover(at, end)
  })
  each(/\\[!-/:-@[-`{-~]/g, (m, at) => { if (!/[([]/.test(m[0][1])) cover(at, at + 2) })
  each(/\$(?:(?:if|ifnot|for)\([^)\n]*\)|else|endif|endfor|sep)\$/g, (m, at) => {
    hide(at, at + m[0].length)
    cover(at, at + m[0].length)
  })
  each(/\$\$(?:(?!\n[ \t]*\n)[^])+?\$\$|\$(?![\s$])(?:(?!\n[ \t]*\n)[^$])*?(?<!\s)\$(?!\d)|\\\((?:(?!\n[ \t]*\n)[^])+?\\\)|\\\[(?:(?!\n[ \t]*\n)[^])+?\\\]/g, (m, at) => {
    const end = at + m[0].length
    spans.push({ start: at, end, innerStart: at, innerEnd: end, whole: 'always' })
    cover(at, end)
  })
  // Links, pictures and [text]{.class}. The link's target isn't shown on the page.
  const target = `(?:\\((?:[^()\\n]|\\([^()\\n]*\\))*\\)(?:${ATTRIBUTES})?|\\[[^\\]\\n]*\\]|${ATTRIBUTES})`
  const link = new RegExp(`!?\\[((?:[^\\[\\]]|\\[[^\\[\\]]*\\](?:\\([^()\\n]*\\))?)*)\\](${target})`, 'g')
  each(link, (m, at) => {
    const end = at + m[0].length
    const innerEnd = end - m[2].length - 1
    spans.push({ start: at, end, innerStart: at + (m[0][0] === '!' ? 2 : 1), innerEnd })
    hide(innerEnd, end)
    cover(innerEnd + 1, end)
  })
  each(/^[ \t]{0,3}\[(?!\^)[^\]\n]+\]:.*$/gm, (m, at) => { hide(at, at + m[0].length); cover(at, at + m[0].length) })
  each(/\[\^[^\]\n]+\]/g, (m, at) => { hide(at, at + m[0].length) })
  each(new RegExp(ATTRIBUTES, 'g'), (m, at) => { hide(at, at + m[0].length); cover(at, at + m[0].length) })
  // <https://...> links show as they are
  each(/<(?:[a-zA-Z][\w+.-]*:|[^\s<>@]+@)[^\s<>]+>/g, (m, at) => {
    const end = at + m[0].length
    spans.push({ start: at, end, innerStart: at + 1, innerEnd: end - 1 })
    cover(at, end)
  })
  // HTML tags
  each(/<([a-zA-Z][\w-]*)(?=[\s/>])[^<>]*>([^<>]*)<\/\1>/g, (m, at) => {
    const end = at + m[0].length
    const innerEnd = end - m[1].length - 3
    spans.push({ start: at, end, innerStart: innerEnd - m[2].length, innerEnd })
  })
  each(/<\/?[a-zA-Z][\w-]*(?=[\s/>])[^<>]*>/g, (m, at) => { hide(at, at + m[0].length); cover(at, at + m[0].length) })
  each(new RegExp(`^([ \\t]*(?:>[ \\t]?)*)((?:${LIST_MARKER})+)`, 'gm'), (m, at) => {
    hide(at + m[1].length, at + m[0].length)
    cover(at + m[1].length, at + m[0].length)
  })

  // Bold, italic, struck out, raised and lowered text, within a paragraph
  const w = '[\\p{L}\\p{N}]'
  const within = '(?:(?!\\n[ \\t]*\\n)[^])*?'
  const marks: [RegExp, number][] = [
    [new RegExp(`\\*\\*\\*(?=[^\\s*])${within}(?<=[^\\s*])\\*\\*\\*(?!\\*)`, 'gu'), 3],
    [new RegExp(`(?<!\\*)\\*\\*(?=\\S)${within}(?<=\\S)\\*\\*(?!\\*)`, 'gu'), 2],
    [new RegExp(`(?<!\\*)\\*(?=[^\\s*])(?:(?!\\n[ \\t]*\\n)(?:\\*\\*|[^*]))*?(?<=[^\\s])\\*(?!\\*)`, 'gu'), 1],
    [new RegExp(`(?<!${w}|_)__(?=\\S)${within}(?<=\\S)__(?!${w}|_)`, 'gu'), 2],
    [new RegExp(`(?<!${w}|_)_(?=[^\\s_])${within}(?<=[^\\s])_(?!${w}|_)`, 'gu'), 1],
    [new RegExp(`~~(?=\\S)${within}(?<=\\S)~~`, 'gu'), 2],
    [/(?<!~)~(?=[^\s~])[^\s~]+~(?!~)/g, 1],
    [/\^(?=[^\s^])[^\s^]+\^/g, 1],
  ]
  for (const [pattern, length] of marks) {
    each(pattern, (m, at) => {
      const end = at + m[0].length
      spans.push({ start: at, end, innerStart: at + length, innerEnd: end - length })
    })
  }
  return { spans, shown: blankOut(source, hidden), blocks, bodyStart }
}

/** For each preview word, the index of the source word it came from, or -1 */
function alignWords(rendered: Word[], source: Word[]): number[] | null {
  const parts = diffArrays(source.map(w => w.text), rendered.map(w => w.text), { timeout: ALIGN_TIMEOUT })
  if (!parts) return null
  const map: number[] = []
  let s = 0
  for (const part of parts) {
    const n = part.value.length
    if (part.removed) s += n
    else if (part.added) for (let i = 0; i < n; i++) map.push(-1)
    else for (let i = 0; i < n; i++) map.push(s++)
  }
  return map
}

// Characters Pandoc prints differently from how they are typed
const TYPED: Record<string, string[]> = {
  '“': ['"'], '”': ['"'], '‘': ["'"], '’': ["'"], '–': ['--'], '—': ['---'], '…': ['...'],
}

/**
 * The Markdown for the selected part of a preview. Only what's selected, but with its markup
 * complete: half a bold phrase brings all of it. If the exact place can't be told, the whole
 * paragraphs around it. Null if it isn't in the source at all.
 */
export function findMarkdown(source: string, rendered: RenderedText): string | null {
  if (rendered.start < 0) {
    const details = rendered.title ? FRONTMATTER.exec(source)?.[0] : undefined
    return details?.match(/^title:.*$/m)?.[0].trimEnd() ?? null
  }
  const { spans, shown, blocks, bodyStart } = readMarkup(source)
  const sourceWords = splitWords(shown)
  const map = alignWords(rendered.words, sourceWords)
  if (!map) return null

  const words = rendered.words
  const first = words.findIndex(w => w.end > rendered.start)
  let last = words.length - 1
  while (last >= 0 && words[last].start >= rendered.end) last--

  const blockAt = (i: number) => blocks.find(b => i >= b.start && i <= b.end)
  /** Where a selected word is in the source; for a word that isn't there as such, what's in its place */
  const locate = (index: number): { start: number; end: number; exact: boolean } | null => {
    if (map[index] >= 0) return { ...sourceWords[map[index]], exact: true }
    let before = index
    while (before >= 0 && map[before] < 0) before--
    let after = index
    while (after < map.length && map[after] < 0) after++
    const from = before >= 0 ? map[before] + 1 : 0
    const to = after < map.length ? map[after] - 1 : sourceWords.length - 1
    // e.g. the $name$ that a filled-in name came from
    if (from <= to) return { start: sourceWords[from].start, end: sourceWords[to].end, exact: false }
    const near = before >= 0 ? sourceWords[map[before]] : after < map.length ? sourceWords[map[after]] : null
    const block = near && blockAt(near.start)
    return block ? { ...block, exact: false } : null
  }

  let start: number
  let end: number
  if (first < 0 || last < first) {
    // Only punctuation is selected: the paragraph it's in
    const near = locate(Math.max(0, Math.min(first < 0 ? last : first, words.length - 1)))
    const block = near && blockAt(near.start)
    if (!words.length || !block) return null
    ;({ start, end } = block)
  } else {
    const a = locate(first)
    const b = locate(last)
    if (!a || !b) return null
    start = a.start + (a.exact ? Math.max(0, rendered.start - words[first].start) : 0)
    end = b.end - (b.exact ? Math.max(0, words[last].end - rendered.end) : 0)
    if (start >= end) return null

    // Punctuation selected before the first word and after the last one
    const gapStart = (i: number) => {
      const w = sourceWords.filter(s => s.end <= i).pop()
      return Math.max(w ? w.end : bodyStart, source.lastIndexOf('\n', i - 1) + 1)
    }
    const gapEnd = (i: number) => {
      const w = sourceWords.find(s => s.start >= i)
      const line = source.indexOf('\n', i)
      return Math.min(w ? w.start : source.length, line < 0 ? source.length : line)
    }
    const lead = rendered.text.slice(rendered.start, words[first].start).replace(/\s/g, '')
    for (const ch of Array.from(lead).reverse()) {
      const gap = gapStart(start)
      const found = [ch, ...(TYPED[ch] ?? [])].map(c => shown.slice(gap, start).lastIndexOf(c)).find(i => i >= 0)
      if (found === undefined) break
      start = gap + found
    }
    const trail = rendered.text.slice(words[last].end, rendered.end).replace(/\s/g, '')
    for (const ch of Array.from(trail)) {
      const gap = shown.slice(end, gapEnd(end))
      const found = [ch, ...(TYPED[ch] ?? [])].map(c => ({ at: gap.indexOf(c), length: c.length })).find(f => f.at >= 0)
      if (!found) break
      end += found.at + found.length
    }
  }

  // Part of a code block is just that code, as it shows. A selection running into or out of one
  // keeps only the selected lines, between fences of their own.
  const codeAt = (i: number) => spans.find(s => s.fence && i >= s.start && i < s.end)
  const startCode = codeAt(start)
  const endCode = codeAt(end - 1)
  let before = ''
  let after = ''
  if (startCode && startCode === endCode) {
    const selected = rendered.text.slice(rendered.start, rendered.end)
    const code = source.slice(startCode.innerStart, startCode.innerEnd)
    if (selected.replace(/\s/g, '') !== code.replace(/\s/g, '')) return selected.replace(/^\n+|\s+$/g, '')
  } else {
    if (startCode && HAS_WORD.test(shown.slice(startCode.innerStart, start))) {
      before = source.slice(startCode.start, startCode.innerStart)
    }
    if (endCode && HAS_WORD.test(shown.slice(end, endCode.innerEnd))) after = `\n${endCode.fence}`
  }

  // Take in the rest of any markup that would be cut
  for (let changed = true; changed;) {
    changed = false
    for (const s of spans) {
      if ((before && s === startCode) || (after && s === endCode)) continue
      if (s.end <= start || s.start >= end || (s.start >= start && s.end <= end)) continue
      const inside = start >= s.innerStart && end <= s.innerEnd
      const text = source.slice(start, end)
      const allOfIt = !HAS_WORD.test(shown.slice(s.innerStart, Math.max(s.innerStart, start)))
        && !HAS_WORD.test(shown.slice(Math.min(end, s.innerEnd), s.innerEnd))
      if (inside && !allOfIt && s.whole !== 'always'
        && !(s.whole === 'across-cells' && /[|\n]| {2,}/.test(text))) continue
      start = Math.min(start, s.start)
      end = Math.max(end, s.end)
      changed = true
    }
  }

  // A whole heading, list item or quoted line keeps its marker, and a heading its {#id}
  const lineStart = source.lastIndexOf('\n', start - 1) + 1
  const lineEnd = (i: number) => { const n = source.indexOf('\n', i); return n < 0 ? source.length : n }
  const prefix = LINE_PREFIX.exec(source.slice(lineStart, lineEnd(start)))?.[0] ?? ''
  const wholeLine = end > lineEnd(start) || !HAS_WORD.test(shown.slice(end, lineEnd(start)))
  let indent = 0
  if (!before && prefix.trim() && wholeLine && start >= lineStart + prefix.length
    && !HAS_WORD.test(shown.slice(lineStart + prefix.length, start))) {
    indent = prefix.length - prefix.trimStart().length
    start = lineStart + indent
  }
  const rest = new RegExp(`^[ \\t]*(?:#+[ \\t]*)?(?:${ATTRIBUTES})?[ \\t\\r]*$`)
  const startsLine = !HAS_WORD.test(shown.slice(source.lastIndexOf('\n', end - 1) + 1, start))
  if (!after && startsLine && rest.test(source.slice(end, lineEnd(end)))) {
    end = lineEnd(end)
    // Headings underlined with === or ---
    const underline = /^\n(?:=+|-+)[ \t\r]*(?=\n|$)/.exec(source.slice(end))
    if (underline) end += underline[0].length
  }

  const text = source.slice(start, end).trimEnd()
  // A nested list copied on its own moves back to the margin
  return before + (indent ? text.replace(new RegExp(`\\n[ \\t]{1,${indent}}`, 'g'), '\n') : text) + after
}
