import { contextBridge, ipcRenderer, IpcRendererEvent, webUtils } from 'electron';
import type { BackendLogEntry, ElectronAPI, FileChangeEvent } from '@verbweaver/shared';


// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
const electronAPI: ElectronAPI = {
  // File operations
  openDirectory: () => ipcRenderer.invoke('dialog:openDirectory'),
  saveFile: (content: string) => ipcRenderer.invoke('dialog:saveFile', content),
  saveJsonFile: (defaultName: string, jsonText: string) => ipcRenderer.invoke('dialog:saveJson', defaultName, jsonText),
  readFile: (filePath: string) => ipcRenderer.invoke('fs:readFile', filePath),
  writeFile: (filePath: string, content: string) => ipcRenderer.invoke('fs:writeFile', filePath, content),
  writeFileBinary: (filePath: string, uint8Array: Uint8Array) => ipcRenderer.invoke('fs:writeFileBinary', filePath, uint8Array),
  readFileBinary: (filePath: string) => ipcRenderer.invoke('fs:readFileBinary', filePath),
  readDirectory: (dirPath: string) => ipcRenderer.invoke('fs:readDirectory', dirPath),
  statFiles: (paths: string[]) => ipcRenderer.invoke('fs:statFiles', paths),
  createDirectory: (dirPath: string) => ipcRenderer.invoke('fs:createDirectory', dirPath),
  deleteFile: (filePath: string) => ipcRenderer.invoke('fs:deleteFile', filePath),
  downloadFile: (filePath: string, originalName: string) => ipcRenderer.invoke('fs:downloadFile', filePath, originalName),
  moveFile: (oldPath: string, newPath: string) => ipcRenderer.invoke('fs:moveFile', oldPath, newPath),
  readProjectFiles: (projectPath: string) => ipcRenderer.invoke('fs:readProjectFiles', projectPath),
  // Utils
  pathExists: (somePath: string) => ipcRenderer.invoke('fs:pathExists', somePath),
  saveBinaryFile: (data: Uint8Array, defaultName?: string) => ipcRenderer.invoke('dialog:saveBinary', data, defaultName),
  
  // Project operations
  createProject: (name: string, path: string, description?: string): Promise<string> => ipcRenderer.invoke('project:create', name, path, description),
  openProject: (path: string): Promise<boolean> => ipcRenderer.invoke('project:open', path),
  getRecentProjects: () => ipcRenderer.invoke('project:getRecent'),
  pruneRecentProjects: () => ipcRenderer.invoke('project:pruneRecent'),
  reseedTemplates: (projectPath: string) => ipcRenderer.invoke('project:reseedTemplates', projectPath),
  seedGlobalTemplates: (baseDir?: string) => ipcRenderer.invoke('templates:seedGlobalDefaults', baseDir),
  describeTemplateDefaults: (baseDir?: string) => ipcRenderer.invoke('templates:describeDefaults', baseDir),
  restoreTemplateDefaults: (baseDir?: string, paths?: string[]) => ipcRenderer.invoke('templates:restoreDefaults', baseDir, paths),
  
  // Git operations
  gitInit: (projectPath: string) => ipcRenderer.invoke('git:init', projectPath),
  gitStatus: (projectPath: string) => ipcRenderer.invoke('git:status', projectPath),
  gitCommit: (projectPath: string, message: string, files?: string[]) => ipcRenderer.invoke('git:commit', projectPath, message, files),
  gitSyncStatus: (projectPath, options) => ipcRenderer.invoke('git:syncStatus', projectPath, options),
  gitPush: (projectPath, options) => ipcRenderer.invoke('git:push', projectPath, options),
  gitPull: (projectPath, options) => ipcRenderer.invoke('git:pull', projectPath, options),
  gitResolvePull: (projectPath, request) => ipcRenderer.invoke('git:resolvePull', projectPath, request),
  gitFinishMerge: (projectPath) => ipcRenderer.invoke('git:finishMerge', projectPath),
  gitAbortMerge: (projectPath) => ipcRenderer.invoke('git:abortMerge', projectPath),
  gitGetBranches: (projectPath: string) => ipcRenderer.invoke('git:getBranches', projectPath),
  gitGetCommits: (projectPath: string, limit?: number) => ipcRenderer.invoke('git:getCommits', projectPath, limit),
  gitCreateBranch: (projectPath: string, branchName: string) => ipcRenderer.invoke('git:createBranch', projectPath, branchName),
  gitSwitchBranch: (projectPath: string, branchName: string) => ipcRenderer.invoke('git:switchBranch', projectPath, branchName),
  gitGetDiff: (projectPath: string, filePath?: string) => ipcRenderer.invoke('git:getDiff', projectPath, filePath),
  gitRevert: (projectPath: string, commitSha: string) => ipcRenderer.invoke('git:revert', projectPath, commitSha),
  gitResetHard: (projectPath: string) => ipcRenderer.invoke('git:resetHard', projectPath),
  
  // System operations
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  showItemInFolder: (path: string) => ipcRenderer.invoke('shell:showItemInFolder', path),
  // Fallback to open arbitrary paths (folders/files)
  openPath: (path: string) => ipcRenderer.invoke('shell:openPath', path),
  // File.path was removed in Electron 32; webUtils is the supported replacement
  getPathForFile: (file: File) => {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },
  
  // Preferences
  getPreferences: () => ipcRenderer.invoke('preferences:get'),
  setPreferences: (prefs: any) => ipcRenderer.invoke('preferences:set', prefs),
  getDataLocations: () => ipcRenderer.invoke('preferences:dataLocations'),
  relaunchApp: () => ipcRenderer.invoke('app:relaunch'),
  
  // Backend operations
  getBackendStatus: () => ipcRenderer.invoke('backend:status'),
  
  // Store operations
  getStoreValue: (key: string) => ipcRenderer.invoke('get-store-value', key),
  setStoreValue: (key: string, value: any) => ipcRenderer.invoke('set-store-value', key, value),
  
  // Events with proper cleanup
  // Manual update check
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  onProjectOpened: (callback: (event: IpcRendererEvent, path: string) => void) => {
    ipcRenderer.on('project:opened', callback);
    return () => ipcRenderer.removeListener('project:opened', callback);
  },
  onBackendLog: (callback: (event: IpcRendererEvent, entry: BackendLogEntry) => void) => {
    ipcRenderer.on('backend:log', callback);
    return () => ipcRenderer.removeListener('backend:log', callback);
  },
  getBackendLog: () => ipcRenderer.invoke('backendLog:get'),
  clearBackendLog: () => ipcRenderer.invoke('backendLog:clear'),
  saveBackendLog: () => ipcRenderer.invoke('backendLog:save'),
  openBackendLogFolder: () => ipcRenderer.invoke('backendLog:openFolder'),
  
  // Menu events
  onMenuNewProject: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('menu-new-project', handler);
    return () => ipcRenderer.removeListener('menu-new-project', handler);
  },
  onMenuOpenProject: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('menu-open-project', handler);
    return () => ipcRenderer.removeListener('menu-open-project', handler);
  },
  onMenuSettings: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('menu-settings', handler);
    return () => ipcRenderer.removeListener('menu-settings', handler);
  },
  onMenuHelpDocumentation: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('menu-help-documentation', handler);
    return () => ipcRenderer.removeListener('menu-help-documentation', handler);
  },
  
  // For Help View
  listDocs: () => ipcRenderer.invoke('docs:list'),
  readDocContent: (fileName: string) => ipcRenderer.invoke('docs:read', fileName),
  readDocImage: (imageName: string) => ipcRenderer.invoke('docs:image', imageName),
  
  // Dependency checker
  checkDependencies: () => ipcRenderer.invoke('dependencies:check'),
  openInstallUrl: (url: string) => ipcRenderer.invoke('dependencies:openInstallUrl', url),
  
  // File watching
  watchProject: (callback: (change: FileChangeEvent) => void) => {
    const listener = (_event: IpcRendererEvent, change: FileChangeEvent) => callback(change);
    ipcRenderer.on('file:changed', listener);
    return () => ipcRenderer.removeListener('file:changed', listener);
  },
  
  // Graph operations (new)
  updateNodeMetadata: (filePath: string, metadataChanges: Record<string, any>) => ipcRenderer.invoke('graph:updateNodeMetadata', filePath, metadataChanges),
  loadGraphData: () => ipcRenderer.invoke('graph:loadData'),
  createNodeFile: (initialNodeData: Partial<any>) => ipcRenderer.invoke('graph:createNodeFile', initialNodeData),
  deleteNodeFile: (relativeFilePath: string) => ipcRenderer.invoke('graph:deleteNodeFile', relativeFilePath),
  createNodeFromTemplateFile: (args: { templateRelativePath: string, newNodeName: string, newParentRelativePath: string, initialMetadata: Record<string, any> }) => ipcRenderer.invoke('graph:createNodeFromTemplateFile', args),
};

// Securely expose the API to the renderer process
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electronAPI', electronAPI);
  } catch (error) {
    console.error('Failed to expose electronAPI to the renderer process:', error);
  }
} else {
  // For environments where contextIsolation is false (less secure, not recommended)
  // @ts-ignore
  (window as any).electronAPI = electronAPI;
} 