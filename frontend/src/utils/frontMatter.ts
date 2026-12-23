// Front matter ("details block") helpers shared by the node store and the Editor (#177).
import * as yaml from 'js-yaml'

// Robust frontmatter detection: allow BOM, leading blank lines, and CRLF.
// Group 1 is the YAML, group 2 the body.
export const FRONTMATTER_RE = /^\uFEFF?(?:\s*\r?\n)*---\s*[\r\n]([\s\S]*?)[\r\n]---\s*(?:\r?\n)?([\s\S]*)$/

// Parse a page into its details and body. Bad YAML gives empty details and the whole text as body.
export function parseMarkdownWithFrontMatter(content: string): { metadata: any, content: string } {
  const match = content.match(FRONTMATTER_RE)
  if (match) {
    try {
      // Use JSON_SCHEMA so timestamps stay as strings, not Date objects
      const metadata = yaml.load(match[1], { schema: yaml.JSON_SCHEMA }) as any
      // Normalize position keys to ensure 'x' and 'y' exist without odd variants
      try {
        const pos = (metadata as any)?.position
        if (pos && typeof pos === 'object') {
          const normalized: any = {}
          const keys = Object.keys(pos)
          // Handle possible boolean-coerced key from YAML 1.1 loaders (e.g., 'y' -> true -> 'true')
          const xKey = keys.find(k => k.toLowerCase() === 'x')
          const yKey = keys.find(k => k.toLowerCase() === 'y') || (keys.includes('true') ? 'true' : undefined)
          if (xKey) {
            const v = (pos as any)[xKey]
            const num = typeof v === 'string' ? Number(v) : v
            normalized.x = typeof num === 'number' && !Number.isNaN(num) ? num : v
          }
          if (yKey) {
            const v = (pos as any)[yKey]
            const num = typeof v === 'string' ? Number(v) : v
            normalized.y = typeof num === 'number' && !Number.isNaN(num) ? num : v
          }
          // Preserve any additional custom keys
          for (const k of keys) {
            const kl = k.toLowerCase()
            if (kl !== 'x' && kl !== 'y' && k !== 'true') {
              (normalized as any)[k] = (pos as any)[k]
            }
          }
          ;(metadata as any).position = normalized
        }
      } catch {}
      return { metadata, content: match[2] }
    } catch (e) {
      console.error('Failed to parse YAML front matter:', e)
    }
  }
  return { metadata: {}, content }
}

// Whether an unfinished merge left conflict markers in the page's details. The details can't be read
// then, so writing the page back from its parsed parts would lose one or both versions (#245).
export function detailsHaveConflict(text: string): boolean {
  return /^\uFEFF?<{7} /.test(text) || /^<{7} /m.test(text.match(FRONTMATTER_RE)?.[1] ?? '')
}

// Convert Date objects to ISO strings so JSON_SCHEMA dumping succeeds
export function sanitizeForYaml(value: any): any {
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(sanitizeForYaml)
  if (value && typeof value === 'object') {
    const out: any = {}
    for (const [k, v] of Object.entries(value)) out[k] = sanitizeForYaml(v)
    return out
  }
  return value
}

function dumpDetails(metadata: any): string {
  // Prefer YAML 1.2-compatible schema to avoid quoting simple keys like 'y'
  let yamlStr = yaml.dump(sanitizeForYaml(metadata), { indent: 2, lineWidth: -1, schema: yaml.JSON_SCHEMA })
  // Final normalization: dequote simple key 'y' when emitted as a quoted key on its own line
  // Safely target indented mapping keys to avoid touching values
  yamlStr = yamlStr.replace(/(^|\n)([ \t]+)'y':/g, '$1$2y:')
  return yamlStr
}

export function stringifyMarkdownWithFrontMatter(metadata: any, content: string): string {
  // Guard against callers passing content that already contains frontmatter
  const body = (content || '').replace(FRONTMATTER_RE, '$2')
  return `---\n${dumpDetails(metadata)}---\n${body}`
}

// ---------------------------------------------------------------------------
// Editing single fields in the full page text (the Editor's details panel)

// Exact split that keeps the body byte-for-byte. Group 1: BOM/blank lines, group 2: YAML.
const BLOCK_RE = /^(\uFEFF?(?:[ \t]*\r?\n)*)---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/

export interface PageDetails {
  /** The page's details, in file order. Empty when there is no block. */
  data: Record<string, unknown>
  /** True when the block exists but isn't valid YAML (or isn't a list of fields). */
  invalid: boolean
}

export function readPageDetails(text: string): PageDetails {
  const m = (text || '').match(BLOCK_RE)
  if (!m) return { data: {}, invalid: false }
  try {
    const data = yaml.load(m[2] || '', { schema: yaml.JSON_SCHEMA })
    if (data === null || data === undefined) return { data: {}, invalid: false }
    if (typeof data !== 'object' || Array.isArray(data)) return { data: {}, invalid: true }
    return { data: data as Record<string, unknown>, invalid: false }
  } catch {
    return { data: {}, invalid: true }
  }
}

/**
 * Rewrite the details block with `change` applied, leaving the body exactly as it was.
 * Adds a block when the page has none. Returns the text unchanged if the block is invalid.
 * Note: YAML comments inside the block are not kept.
 */
export function updatePageDetails(text: string, change: (data: Record<string, unknown>) => Record<string, unknown>): string {
  const src = text || ''
  const { data, invalid } = readPageDetails(src)
  if (invalid) return src
  const m = src.match(BLOCK_RE)
  const eol = /\r\n/.test(m ? m[0] : src) ? '\r\n' : '\n'
  const next = change({ ...data })
  const yamlStr = Object.keys(next).length ? dumpDetails(next) : ''
  const block = `---${eol}${yamlStr.replace(/\n/g, eol)}---${eol}`
  if (m) return m[1] + block + src.slice(m[0].length)
  const bom = src.startsWith('\uFEFF') ? '\uFEFF' : ''
  return bom + block + src.slice(bom.length)
}

export function setPageDetail(text: string, key: string, value: unknown): string {
  return updatePageDetails(text, (d) => { d[key] = value; return d })
}

export function removePageDetail(text: string, key: string): string {
  return updatePageDetails(text, (d) => { delete d[key]; return d })
}

/** Rename a field and keep its place in the list. */
export function renamePageDetail(text: string, from: string, to: string): string {
  if (from === to) return text
  return updatePageDetails(text, (d) => {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(d)) {
      if (k === to) continue
      out[k === from ? to : k] = v
    }
    return out
  })
}

// Fields the app manages itself. Hidden from the panel and can't be used as names.
export const HIDDEN_DETAILS = new Set([
  'id', 'type', 'created', 'modified', 'links', 'task', 'position', 'locked', 'status', 'linkLabel',
])
// Older pages keep task details at the top level. Tasks still reads them (as a fallback for
// task.*), so they're edited in Tasks, not here, where only Tasks' own choices are valid.
export const TASK_DETAILS = new Set([
  'priority', 'assignee', 'dueDate', 'startDate', 'completedDate', 'levelOfEffort', 'estimatedHours', 'actualHours',
])
/** True when the Details bar should not show this field. */
export const isManagedDetail = (key: string) => HIDDEN_DETAILS.has(key) || TASK_DETAILS.has(key)
// Built-in fields that must be a list
export const LIST_DETAILS = new Set(['tags'])
// Names that can't be used for a new or renamed detail
export const RESERVED_DETAILS = new Set([...HIDDEN_DETAILS, ...TASK_DETAILS, ...LIST_DETAILS])

export const DETAIL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/

/** Why a field name can't be used, or null when it's fine. */
export function detailNameProblem(name: string, existing: Iterable<string>, current?: string, opts: { asList?: boolean } = {}): string | null {
  const n = name.trim()
  if (!n) return 'Give the detail a name.'
  if (!DETAIL_NAME_RE.test(n)) return 'Use letters, numbers, - and _ only, starting with a letter.'
  if (TASK_DETAILS.has(n)) return `"${n}" is a task detail. Set it in Tasks.`
  if (LIST_DETAILS.has(n) && !(opts.asList && current === undefined)) return `"${n}" must be a list. Tick List to add it.`
  if (RESERVED_DETAILS.has(n) && !LIST_DETAILS.has(n)) return `"${n}" is used by Verbweaver. Pick another name.`
  for (const k of existing) {
    if (k !== current && k === n) return `This page already has "${n}".`
  }
  return null
}

/** Turn what the writer typed into a YAML value: whole/decimal numbers and true/false keep their type. */
export function parseDetailValue(input: string): string | number | boolean {
  const t = input.trim()
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(t)) return Number(t)
  if (t === 'true') return true
  if (t === 'false') return false
  return input
}

/** True for a list of plain values (text, numbers, true/false), which the Details bar can edit. */
export function isSimpleList(v: unknown): v is Array<string | number | boolean> {
  return Array.isArray(v) && v.every(i => typeof i === 'string' || typeof i === 'number' || typeof i === 'boolean')
}

/** Split typed text into list items: commas or new lines separate them, blanks are dropped. */
export function splitListInput(input: string): string[] {
  return input.split(/[,\n]/).map(t => t.trim()).filter(Boolean)
}

/** Text shown in the value box, or null when the value is a list or group (edit those in the text). */
export function formatDetailValue(v: unknown): string | null {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v)
  return null
}

/**
 * Field names used on other pages, for suggestions. If the same name is spelled several ways,
 * the most common spelling wins.
 */
export function collectDetailNames(pages: Iterable<Record<string, unknown> | undefined | null>): string[] {
  const counts = new Map<string, Map<string, number>>()
  for (const meta of pages) {
    if (!meta || typeof meta !== 'object') continue
    for (const k of Object.keys(meta)) {
      if (RESERVED_DETAILS.has(k) || !DETAIL_NAME_RE.test(k)) continue
      const lower = k.toLowerCase()
      const spellings = counts.get(lower) || new Map<string, number>()
      spellings.set(k, (spellings.get(k) || 0) + 1)
      counts.set(lower, spellings)
    }
  }
  const out: string[] = []
  for (const spellings of counts.values()) {
    out.push([...spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0])
  }
  return out.sort((a, b) => a.localeCompare(b))
}

/** Match a typed name to an existing spelling (`Chapter` → `chapter`) so pages stay consistent. */
export function canonicalDetailName(name: string, known: string[]): string {
  const n = name.trim()
  return known.find(k => k.toLowerCase() === n.toLowerCase()) || n
}
