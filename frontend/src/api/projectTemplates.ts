import { isElectron } from '@verbweaver/shared'
import { desktopTemplatesApi } from './desktop-templates'
import { templatesApi, Template } from './templates'

/**
 * Lists the open project's node templates: from disk on desktop (by project path),
 * over HTTP on web (by project id). Returns null when the needed identifier is missing.
 */
export async function listProjectTemplates(
  projectPath: string | null | undefined,
  projectId: string | number | null | undefined
): Promise<Template[] | null> {
  if (isElectron()) {
    return projectPath ? desktopTemplatesApi.listTemplates(projectPath) : null
  }
  return projectId ? templatesApi.listTemplates(String(projectId)) : null
}
