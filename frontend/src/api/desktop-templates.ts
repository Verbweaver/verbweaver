import { Template } from './templates'
import { parseMarkdownWithFrontMatter } from '../utils/frontMatter'

// Desktop-specific template operations using Electron APIs
export const desktopTemplatesApi = {
  /** The project's node templates, from templates/nodes/. */
  listTemplates: async (projectPath: string): Promise<Template[]> => {
    const api = window.electronAPI
    if (!api) throw new Error('Electron API not available')
    const folder = `${projectPath.replace(/\\/g, '/')}/templates/nodes`
    await api.createDirectory(folder)
    const entries = await api.readDirectory(folder)
    const templates: Template[] = []
    for (const entry of entries) {
      if (entry.type !== 'file' || !entry.name.endsWith('.md')) continue
      const { metadata, content } = parseMarkdownWithFrontMatter(await api.readFile(`${folder}/${entry.name}`))
      const name = entry.name.replace(/\.md$/, '')
      const details = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}
      templates.push({
        // Flattened (no nodes/): saved settings such as the default template use this form
        path: `templates/${entry.name}`,
        name,
        // A template without a details block is named after its file (#236)
        metadata: { ...details, title: String(details.title || name) },
        content: content.trim(),
      })
    }
    return templates
  },
}

// Create a node from a template in desktop mode
export const createNodeFromTemplateDesktop = async (
  templateRelativePath: string, // e.g., "MyTemplate.md" or "folder/MyTemplate.md"
  newNodeName: string,
  newParentRelativePath: string, // e.g., "nodes" or "nodes/subfolder"
  initialMetadata?: Record<string, any>
): Promise<any> => { // Return type should ideally match the expected node structure or void
  if (!window?.electronAPI || typeof window.electronAPI.createNodeFromTemplateFile !== 'function') {
    console.error("[desktopTemplatesApi] Electron API or createNodeFromTemplateFile not available");
    throw new Error('Electron API function createNodeFromTemplateFile not available');
  }
  console.log("[desktopTemplatesApi] createNodeFromTemplateDesktop called with:", 
    {
      templateRelativePath,
      newNodeName,
      newParentRelativePath,
      initialMetadata
    }
  );
  // This will call the function exposed from the main process via preload
  return window.electronAPI.createNodeFromTemplateFile({
    templateRelativePath,
    newNodeName,
    newParentRelativePath,
    initialMetadata: initialMetadata ?? {},
  });
}; 