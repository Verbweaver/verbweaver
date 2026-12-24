/** The message from an IPC error, without Electron's "Error invoking remote method '...': Error:" prefix. */
export function ipcErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}
