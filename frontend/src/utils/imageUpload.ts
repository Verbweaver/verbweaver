// Save files into the project's uploads/ folder on desktop and web, and build image lines (#178)
import { isElectron } from '@verbweaver/shared'
import { editorApi } from '../api/editorApi'
import { useProjectStore } from '../store/projectStore'
import { FileStorage } from './fileStorage'

export interface SavedUpload {
  /** Project-relative path, e.g. `uploads/map.png` */
  path: string
  /** Final file name (may have " (n)" added) */
  name: string
  originalName: string
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|tiff?)$/i

export function isImageFile(file: File): boolean {
  return (file.type || '').startsWith('image/') || IMAGE_EXT.test(file.name || '')
}

const MIME_EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'image/avif': 'avif', 'image/tiff': 'tiff',
}

/** Name for a pasted screenshot, e.g. `pasted-20261130-142501.png` */
export function pastedImageName(mime: string, now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
  return `pasted-${stamp}.${MIME_EXT[mime] || 'png'}`
}

/**
 * Clipboard images usually arrive as "image.png" (or with no name). Give them a
 * timestamped name so pastes don't pile up as "image (1).png", "image (2).png"...
 */
export function renamePastedImage(file: File, now: Date = new Date()): File {
  const generic = !file.name || /^image\.\w+$/i.test(file.name)
  if (!generic) return file
  return new File([file], pastedImageName(file.type, now), { type: file.type, lastModified: file.lastModified })
}

/** `![map](uploads/map.png)`: alt text is the name without its extension; spaces and parentheses are encoded. */
export function imageMarkdown(path: string, name: string): string {
  const alt = name.replace(/\.[^.]+$/, '').replace(/[[\]]/g, '')
  // encodeURIComponent leaves ( and ) alone; encode them too so the link can't end early
  const url = path.replace(/\\/g, '/').split('/')
    .map(seg => encodeURIComponent(seg).replace(/\(/g, '%28').replace(/\)/g, '%29'))
    .join('/')
  return `![${alt}](${url})`
}

/**
 * Save files to `uploads/` and return their project-relative paths. Desktop writes through
 * Electron, next to a `<file>.metadata.md` like the sidebar's Upload file(s) button; the web
 * version posts them to the backend, which does the same. Throws if nothing could be saved.
 */
export async function saveUploads(files: File[]): Promise<SavedUpload[]> {
  if (files.length === 0) return []
  const { currentProject, currentProjectPath } = useProjectStore.getState()

  if (isElectron() && window.electronAPI) {
    if (!currentProjectPath) throw new Error('No project is open')
    const root = currentProjectPath.replace(/\\/g, '/').replace(/\/+$/, '')
    const saved: SavedUpload[] = []
    for (const f of files) {
      const sf = await FileStorage.uploadFile(f, 'upload')
      if (!sf) continue
      const rel = FileStorage.relativePathInside(sf.path, root) ?? `uploads/${sf.name}`
      const meta = `---\nid: upload-${Date.now()}-${Math.random().toString(36).slice(2)}\ntitle: ${JSON.stringify(sf.originalName)}\ntype: file\ntask:\n  tracked: false\n---\n`
      await window.electronAPI.writeFile(`${root}/${rel}.metadata.md`, meta)
      saved.push({ path: rel, name: sf.name, originalName: sf.originalName })
    }
    if (saved.length === 0) throw new Error('Could not save the file(s)')
    return saved
  }

  if (!currentProject) throw new Error('No project is open')
  return editorApi.uploadFiles(currentProject.id, files)
}
