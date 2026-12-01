// Small image previews under `![](...)` lines while editing (#178)
import type { editor as MonacoEditor } from 'monaco-editor'

export interface ImageRef {
  /** 1-based line number */
  line: number
  src: string
}

const IMAGE_RE = /!\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g
const HTML_IMG_RE = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi

/** Every image link (Markdown or `<img src>`) with the line it's on. */
export function findImageRefs(text: string): ImageRef[] {
  const refs: ImageRef[] = []
  const lines = (text || '').split('\n')
  let inFence = false
  lines.forEach((ln, i) => {
    if (/^\s*(```|~~~)/.test(ln)) { inFence = !inFence; return }
    if (inFence) return
    for (const m of ln.matchAll(IMAGE_RE)) refs.push({ line: i + 1, src: m[1].replace(/^<|>$/g, '') })
    for (const m of ln.matchAll(HTML_IMG_RE)) refs.push({ line: i + 1, src: m[1] })
  })
  return refs
}

const EXT_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif', tif: 'image/tiff', tiff: 'image/tiff',
}

/** Content type from a file name; SVGs need it to render from a Blob. */
export function mimeForPath(path: string): string {
  const ext = (path.split('.').pop() || '').toLowerCase()
  return EXT_MIME[ext] || 'application/octet-stream'
}

export function isRemoteSrc(src: string): boolean {
  return /^(https?:|data:)/i.test(src)
}

function normalize(parts: string[]): string | null {
  const out: string[] = []
  for (const seg of parts) {
    if (!seg || seg === '.') continue
    if (seg === '..') { if (out.length === 0) return null; out.pop(); continue }
    out.push(seg)
  }
  return out.join('/')
}

/**
 * Project-relative paths to try for a local image, in the order the preview and exports use:
 * from the project root first, then from the page's folder. `/uploads/x.png` means the
 * project root. Paths that leave the project are dropped.
 */
export function imageCandidates(src: string, pagePath?: string | null): string[] {
  if (!src || isRemoteSrc(src)) return []
  let decoded = src.replace(/\\/g, '/')
  try { decoded = decodeURIComponent(decoded) } catch { /* keep as written */ }
  if (decoded.startsWith('/')) {
    const p = normalize(decoded.slice(1).split('/'))
    return p ? [p] : []
  }
  const out: string[] = []
  const fromRoot = normalize(decoded.split('/'))
  if (fromRoot) out.push(fromRoot)
  const pageDir = (pagePath || '').replace(/\\/g, '/').split('/').slice(0, -1)
  if (pageDir.length) {
    const fromPage = normalize([...pageDir, ...decoded.split('/')])
    if (fromPage && !out.includes(fromPage)) out.push(fromPage)
  }
  return out
}

export interface ThumbnailOptions {
  /** Project-relative path of the open page, for page-relative image links */
  getPagePath: () => string | null | undefined
  /** Bytes of a project file, or null if it can't be read */
  loadFile: (projectRelPath: string) => Promise<Blob | null>
}

const THUMB_MAX_HEIGHT = 120
const ZONE_HEIGHT = THUMB_MAX_HEIGHT + 12

/**
 * Show image thumbnails under their lines in a Monaco editor. Returns a disposer.
 * Updates after edits (debounced); missing images show nothing.
 */
export function attachImageThumbnails(editor: MonacoEditor.IStandaloneCodeEditor, opts: ThumbnailOptions): () => void {
  let zoneIds: string[] = []
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  // Blob URLs by project-relative path; failures aren't cached, so a file uploaded later shows up
  const cache = new Map<string, Promise<string | null>>()

  const urlFor = (rel: string): Promise<string | null> => {
    const hit = cache.get(rel)
    if (hit) return hit
    const p = opts.loadFile(rel)
      .then(blob => (blob && blob.size > 0 ? URL.createObjectURL(blob) : null))
      .catch(() => null)
      .then(url => { if (!url) cache.delete(rel); return url })
    cache.set(rel, p)
    return p
  }

  const resolveSrc = async (src: string): Promise<string | null> => {
    if (isRemoteSrc(src)) return src
    for (const rel of imageCandidates(src, opts.getPagePath())) {
      const url = await urlFor(rel)
      if (url) return url
    }
    return null
  }

  const revokeAll = () => {
    for (const p of cache.values()) p.then(url => { if (url && url.startsWith('blob:')) URL.revokeObjectURL(url) })
    cache.clear()
  }

  const clearZones = () => {
    if (zoneIds.length === 0) return
    const ids = zoneIds
    zoneIds = []
    try { editor.changeViewZones((acc) => ids.forEach(id => acc.removeZone(id))) } catch { /* editor gone */ }
  }

  const refresh = async () => {
    const model = editor.getModel()
    if (!model || disposed) return
    const gen = ++generation
    const byLine = new Map<number, string[]>()
    for (const ref of findImageRefs(model.getValue())) {
      const list = byLine.get(ref.line) || []
      list.push(ref.src)
      byLine.set(ref.line, list)
    }
    const resolved = await Promise.all(
      [...byLine.entries()].map(async ([line, srcs]) => ({
        line,
        urls: (await Promise.all(srcs.map(resolveSrc))).filter((u): u is string => !!u),
      }))
    )
    if (gen !== generation || disposed) return
    clearZones()
    const lineCount = model.getLineCount()
    try {
      editor.changeViewZones((acc) => {
        for (const { line, urls } of resolved) {
          if (urls.length === 0 || line > lineCount) continue
          const dom = document.createElement('div')
          dom.className = 'vw-image-thumbs'
          dom.style.cssText = 'display:flex;gap:8px;align-items:flex-start;padding:4px 0;pointer-events:none;overflow:hidden;'
          for (const url of urls) {
            const img = document.createElement('img')
            img.src = url
            img.alt = ''
            img.style.cssText = `max-height:${THUMB_MAX_HEIGHT}px;max-width:320px;object-fit:contain;border-radius:4px;border:1px solid rgba(127,127,127,0.3);`
            dom.appendChild(img)
          }
          zoneIds.push(acc.addZone({ afterLineNumber: line, heightInPx: ZONE_HEIGHT, domNode: dom, suppressMouseDown: true }))
        }
      })
    } catch { /* editor gone */ }
  }

  const schedule = (delay = 300) => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { timer = null; void refresh() }, delay)
  }

  const subs: Array<{ dispose: () => void }> = []
  subs.push(editor.onDidChangeModelContent(() => schedule()))
  subs.push(editor.onDidChangeModel(() => { revokeAll(); clearZones(); schedule(0) }))
  schedule(0)

  return () => {
    disposed = true
    if (timer) clearTimeout(timer)
    subs.forEach(s => { try { s.dispose() } catch { /* ignore */ } })
    clearZones()
    revokeAll()
  }
}
