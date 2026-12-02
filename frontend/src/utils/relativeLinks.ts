// Resolve a link written in a page (e.g. "../chapters/two.md#scene") to a project-relative path
// and optional anchor. Used by the Editor and the Viewer (#189).
export function resolveRelativePath(baseProjectRelativePath: string, rawHref: string): { path: string; anchor: string | null } {
  // Split anchor if present
  const [hrefPathRaw, anchorRaw] = rawHref.split('#', 2)
  const hrefPath = hrefPathRaw || ''
  const normalize = (baseFileRel: string, rel: string) => {
    const base = baseFileRel.replace(/\\/g, '/').replace(/\/$/, '')
    const parts = base.split('/')
    // remove filename
    parts.pop()
    const segs = rel.replace(/\\/g, '/').split('/')
    for (const s of segs) {
      if (s === '' || s === '.') continue
      if (s === '..') { if (parts.length > 0) parts.pop(); continue }
      parts.push(s)
    }
    return parts.join('/')
  }
  let projectRel: string
  if (hrefPath.startsWith('/')) {
    projectRel = hrefPath.replace(/^\/+/, '') // absolute repo-relative
  } else if (hrefPath === '' && anchorRaw) {
    // pure anchor link
    projectRel = baseProjectRelativePath
  } else {
    projectRel = normalize(baseProjectRelativePath, hrefPath)
  }
  return { path: projectRel, anchor: anchorRaw || null }
}
