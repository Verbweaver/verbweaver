import { isElectron, type DependencyStatus } from '@verbweaver/shared'

/** Checks the external tools (Pandoc, Tectonic, ...). Desktop only; the web build gets []. */
export async function getDependencyStatus(): Promise<DependencyStatus[]> {
  return isElectron() && window.electronAPI ? window.electronAPI.checkDependencies() : []
}

/** Opens a tool's install page: through the main process on desktop, in a new tab on web. */
export async function openInstallUrl(url: string): Promise<void> {
  if (isElectron() && window.electronAPI) {
    await window.electronAPI.openInstallUrl(url)
  } else {
    window.open(url, '_blank')
  }
}
