import { apiClient } from './client'
import { sanitizePreviewHtml } from '../utils/sanitizeHtml'

export interface FileNode {
  path: string
  name: string
  type: 'file' | 'directory'
  children?: FileNode[]
  metadata?: any
}

export interface FileCreate {
  path: string
  name: string
  content?: string
  metadata?: any
}

export const editorApi = {
  /**
   * Render a preview. The desktop app sends its project folder (`projectPath`); the web
   * version sends `projectId` and the server finds the folder, so images can show.
   */
  previewMarkdown: async (markdown: string, projectPath?: string, filePath?: string, projectId?: string): Promise<string> => {
    const requestBody = {
      markdown_text: typeof markdown === 'string' ? markdown : (markdown ?? ''),
      project_path: projectPath,
      file_path: filePath,
      project_id: projectId
    }
    
    const response = await apiClient.post('/preview', requestBody, {
      responseType: 'text',
    })
    return sanitizePreviewHtml(response.data as string)
  },

  /** Save files into the project's uploads/ folder (web version). Returns project-relative paths. */
  uploadFiles: async (projectId: string, files: File[]): Promise<Array<{ path: string; name: string; originalName: string }>> => {
    const form = new FormData()
    for (const f of files) form.append('files', f, f.name)
    const response = await apiClient.post(`/editor/${projectId}/uploads`, form, {
      // Overrides the client's JSON default; axios leaves the boundary to the browser
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    return response.data?.files || []
  },

  /** A project file's bytes (web version), e.g. for image thumbnails. */
  getRawFile: async (projectId: string, path: string): Promise<Blob> => {
    const encodePath = (p: string) => p.replace(/\\/g, '/').split('/').map(seg => encodeURIComponent(seg)).join('/')
    const response = await apiClient.get(`/editor/${projectId}/raw/${encodePath(path)}`, { responseType: 'blob' })
    return response.data as Blob
  },

  getFileTree: async (projectId: string, path: string = ''): Promise<FileNode[]> => {
    const response = await apiClient.get(`/editor/${projectId}/tree`, {
      params: { path }
    })
    return response.data.tree || []
  },

  /**
   * Read a file. By default a page's details block is split off into `metadata`;
   * with `raw` the whole text comes back as `content`, details included (the Editor uses this).
   */
  getFile: async (projectId: string, path: string, options?: { raw?: boolean }): Promise<{ path: string; name: string; content: string; metadata?: any }> => {
    const normalize = (p: string) => p.replace(/\\/g, '/');
    const encodePath = (p: string) => normalize(p).split('/').map(seg => encodeURIComponent(seg)).join('/');
    const response = await apiClient.get(`/editor/${projectId}/files/${encodePath(path)}`, {
      params: options?.raw ? { raw: true } : undefined,
    })
    return response.data
  },

  /** Save a file. With `raw`, `content` is the whole text (details included) and is written as-is. */
  writeFile: async (projectId: string, path: string, content: string, metadata?: any, options?: { raw?: boolean }): Promise<any> => {
    const normalize = (p: string) => p.replace(/\\/g, '/');
    const encodePath = (p: string) => normalize(p).split('/').map(seg => encodeURIComponent(seg)).join('/');
    const response = await apiClient.put(`/editor/${projectId}/files/${encodePath(path)}`, {
      content,
      metadata,
      ...(options?.raw ? { raw: true } : {}),
    })
    return response.data
  },

  createFile: async (projectId: string, path: string, content: string = '', options?: { raw?: boolean; metadata?: any; nameOverride?: string }): Promise<any> => {
    const fileName = path.split('/').pop() || 'untitled.md'
    const filePath = path
    
    const response = await apiClient.post(`/editor/${projectId}/files`, {
      path: filePath,
      name: options?.nameOverride || fileName,
      content: content,
      metadata: options?.metadata ?? {
        type: 'file',
        created_at: new Date().toISOString()
      },
      raw: !!options?.raw
    })
    return response.data
  },

  searchFiles: async (
    projectId: string,
    params: { query: string; regex?: boolean; caseSensitive?: boolean }
  ): Promise<{ results: Array<{ path: string; count: number }>; count: number }> => {
    const response = await apiClient.post(`/editor/${projectId}/search`, {
      query: params.query,
      regex: Boolean(params.regex),
      case_sensitive: Boolean(params.caseSensitive),
    })
    return response.data
  },
}
