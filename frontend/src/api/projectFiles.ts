// Read and create text files in the open project, on desktop (over IPC) and web (over HTTP).
import { isElectron } from '@verbweaver/shared'
import { useProjectStore } from '../store/projectStore'
import { editorApi } from './editorApi'

export const FILE_EXISTS_MESSAGE = 'A file with that name already exists'

const slashes = (p: string) => p.replace(/\\/g, '/')

function projectRoot(): string {
  const root = useProjectStore.getState().currentProjectPath
  if (!root) throw new Error('No project is open')
  return slashes(root).replace(/\/$/, '')
}

function projectId(): string {
  const id = useProjectStore.getState().currentProject?.id
  if (!id) throw new Error('No project is open')
  return String(id)
}

/** What to tell the user about a failed call: the server's own words, else the error's. */
export function errorMessage(error: unknown, fallback: string): string {
  const e = error as { response?: { data?: { detail?: unknown } }; message?: string } | undefined
  const detail = e?.response?.data?.detail
  if (typeof detail === 'string' && detail) return detail
  return e?.message || fallback
}

export async function projectFileExists(relPath: string): Promise<boolean> {
  if (isElectron() && window.electronAPI) return window.electronAPI.pathExists(`${projectRoot()}/${relPath}`)
  try {
    await editorApi.getFile(projectId(), relPath, { raw: true })
    return true
  } catch (error) {
    if ((error as { response?: { status?: number } })?.response?.status === 404) return false
    throw error
  }
}

export async function readProjectFile(relPath: string): Promise<string> {
  if (isElectron() && window.electronAPI) return window.electronAPI.readFile(`${projectRoot()}/${relPath}`)
  return (await editorApi.getFile(projectId(), relPath, { raw: true })).content
}

/** Create a file with exactly this text, never replacing one that's there. Returns its project-relative path. */
export async function createProjectFile(relPath: string, content: string): Promise<string> {
  const rel = slashes(relPath).replace(/\/{2,}/g, '/')
  if (isElectron() && window.electronAPI) {
    const abs = `${projectRoot()}/${rel}`
    if (await window.electronAPI.pathExists(abs)) throw new Error(FILE_EXISTS_MESSAGE)
    await window.electronAPI.writeFile(abs, content)
    return rel
  }
  const created = await editorApi.createFile(projectId(), rel, content, { raw: true })
  return created?.path ? slashes(created.path) : rel
}
