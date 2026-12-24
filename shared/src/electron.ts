/**
 * The API that desktop/src/preload.ts exposes to the renderer as window.electronAPI.
 * preload.ts implements this interface and the frontend types window.electronAPI with it,
 * so the two can't drift apart.
 */
/* Several IPC payloads are loosely shaped JSON (front matter, preferences); they stay `any`
   until their callers are typed. */
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { UpdateCheckOutcome } from './types';

export interface DocFile {
  name: string;
  path: string; // filename for docs, relative path for general case
  title?: string; // first H1 of a Markdown doc, else the file name
  type: 'file' | 'directory';
  children?: DocFile[];
}

/** Where a backend log line came from: the backend's stdout/stderr, or the app itself. */
export type BackendLogStream = 'stdout' | 'stderr' | 'app';

/** One line of the backend console log (Settings > Console Log, #207). */
export interface BackendLogEntry {
  /** ISO timestamp when the desktop app received the line */
  time: string;
  stream: BackendLogStream;
  text: string;
}

/** Result of checking one external tool (IPC 'dependencies:check'). */
export interface DependencyStatus {
  name: string;
  available: boolean;
  version?: string;
  installUrl?: string;
  installInstructions?: string;
  /** Where the binary was found */
  source?: 'bundled' | 'system';
}

/**
 * A batch of files that changed in the open project (IPC 'file:changed', issue #172).
 * Paths are relative to the project root with '/' separators. An empty list means
 * "something changed" without names, so refresh everything.
 */
export interface FileChangeEvent {
  paths: string[];
}

/** A file changed both here and in the online copy. */
export interface GitConflict {
  /** Path from the repository root, which identifies the file in GitResolveRequest */
  repoPath: string;
  /** Path from the project folder; null for a file elsewhere in a larger repository */
  projectPath: string | null;
  deletedBy: 'me' | 'them' | null;
  /** Whether it can be combined in the Editor */
  canEdit: boolean;
  /** Whether the file still has places where a version must be chosen */
  unsettled: boolean;
}

export interface GitSyncStatus {
  /** The online branch this one follows, such as "origin/main"; null if there is none */
  upstream: string | null;
  /** Commits not pushed yet, and commits that can be pulled, as of the last fetch */
  ahead: number;
  behind: number;
  /** Project files that pulling would change */
  incoming: string[];
  /** Those that would need a choice between two versions. Empty if Git is older than 2.38. */
  willConflict: string[];
  /** Set while a merge is unfinished, with the files still to resolve */
  merge: { conflicts: GitConflict[] } | null;
  /** Why asking the remote failed; the counts are then from the last time it worked */
  fetchError: string | null;
}

export interface GitSyncOptions {
  /** Started by a timer rather than the user, so never ask for a password */
  background?: boolean;
}

export interface GitFailure {
  status: 'failed';
  /** What went wrong and what to do about it */
  message: string;
  /** Git's own output, when `message` replaces it */
  details?: string;
}

export type GitPushResult = { status: 'pushed' } | { status: 'upToDate' } | GitFailure;

export type GitPullResult =
  | { status: 'upToDate' }
  | { status: 'updated' }
  /** The pull was undone. `head` and `upstream` are the two commits, for GitResolveRequest. */
  | { status: 'conflicts'; head: string; upstream: string; conflicts: GitConflict[] }
  /** Some files were left to edit by hand; the merge stays open until finished or cancelled. */
  | { status: 'merging'; conflicts: GitConflict[] }
  | GitFailure;

export type GitMergeResult = { status: 'done' } | GitFailure;

export type GitConflictChoice = 'mine' | 'theirs' | 'edit';

export interface GitResolveRequest {
  head: string;
  upstream: string;
  /** By GitConflict.repoPath */
  choices: Record<string, GitConflictChoice>;
}

export interface ElectronAPI {
  // File operations
  openDirectory: () => Promise<{ canceled: boolean; filePaths: string[] }>;
  saveFile: (content: string) => Promise<{ canceled: boolean; filePath?: string }>;
  saveJsonFile: (defaultName: string, jsonText: string) => Promise<{ canceled: boolean; filePath?: string }>;
  readFile: (filePath: string) => Promise<string>;
  writeFile: (filePath: string, content: string) => Promise<void>;
  writeFileBinary: (filePath: string, uint8Array: Uint8Array) => Promise<{ success: boolean }>;
  readFileBinary: (filePath: string) => Promise<Uint8Array>;
  readDirectory: (dirPath: string) => Promise<Array<{ name: string; path: string; type: 'file' | 'directory' }>>;
  statFiles: (paths: string[]) => Promise<Array<{ path: string; size: number; mtimeMs: number } | null>>;
  createDirectory: (dirPath: string) => Promise<{ success: boolean }>;
  deleteFile: (filePath: string) => Promise<void>;
  downloadFile: (filePath: string, originalName: string) => Promise<{ success: boolean; data: Buffer; filename: string; mimeType: string }>;
  moveFile: (oldPath: string, newPath: string) => Promise<{ success: boolean; titleUpdated?: boolean; linksUpdated?: number }>;
  readProjectFiles: (projectPath: string) => Promise<Array<{ path: string; isDirectory: boolean }>>;
  pathExists: (somePath: string) => Promise<boolean>;
  saveBinaryFile: (data: Uint8Array, defaultName?: string) => Promise<{ canceled: boolean; filePath?: string }>;
  
  // Project operations
  createProject: (name: string, path: string, description?: string) => Promise<string>;
  /** Resolves to false if the folder isn't a project and the user chose not to set it up. */
  openProject: (path: string) => Promise<boolean>;
  getRecentProjects: () => Promise<string[]>;
  pruneRecentProjects: () => Promise<string[]>;
  reseedTemplates: (projectPath: string) => Promise<{ success: boolean }>;
  /** Add missing global templates and update untouched ones; never replaces the user's edits. */
  seedGlobalTemplates: (baseDir?: string) => Promise<{ success: boolean; message?: string; added?: string[]; updated?: string[]; kept?: string[] }>;
  /** Global templates (paths like templates/nodes/Basic.md) that have a shipped default, and which differ from it. */
  describeTemplateDefaults: (baseDir?: string) => Promise<{ withDefault: string[]; changed: string[] }>;
  /** Replace global templates with the shipped defaults: the given paths, or every changed one. */
  restoreTemplateDefaults: (baseDir?: string, paths?: string[]) => Promise<{ restored: string[] }>;
  
  // Git operations
  gitInit: (projectPath: string) => Promise<void>;
  gitStatus: (projectPath: string) => Promise<any>;
  gitCommit: (projectPath: string, message: string, files?: string[]) => Promise<void>;
  /** How the project compares with its online copy. `fetch` asks the remote first. */
  gitSyncStatus: (projectPath: string, options?: { fetch?: boolean }) => Promise<GitSyncStatus>;
  gitPush: (projectPath: string, options?: GitSyncOptions) => Promise<GitPushResult>;
  /** Never leaves a merge open: a pull with conflicts is undone and reported. */
  gitPull: (projectPath: string, options?: GitSyncOptions) => Promise<GitPullResult>;
  /** Redo a pull that had conflicts, with a choice for each file. */
  gitResolvePull: (projectPath: string, request: GitResolveRequest) => Promise<GitPullResult>;
  gitFinishMerge: (projectPath: string) => Promise<GitMergeResult>;
  gitAbortMerge: (projectPath: string) => Promise<GitMergeResult>;
  gitGetBranches: (projectPath: string) => Promise<Array<{ name: string; is_current: boolean; is_remote: boolean }>>;
  gitGetCommits: (projectPath: string, limit?: number) => Promise<Array<{ sha: string; author: string; email: string; date: string; message: string }>>;
  gitCreateBranch: (projectPath: string, branchName: string) => Promise<void>;
  gitSwitchBranch: (projectPath: string, branchName: string) => Promise<void>;
  gitGetDiff: (projectPath: string, filePath?: string) => Promise<string>;
  gitRevert: (projectPath: string, commitSha: string) => Promise<void>;
  gitResetHard: (projectPath: string) => Promise<void>;
  
  // System operations
  getAppVersion: () => Promise<string>;
  openExternal: (url: string) => Promise<void>;
  checkForUpdates: () => Promise<UpdateCheckOutcome>;
  showItemInFolder: (path: string) => Promise<void>;
  /** Resolves to '' on success, or an error message (e.g. the file doesn't exist). */
  openPath: (path: string) => Promise<string>;
  /** Absolute path of a File picked in a file input or dropped; '' if it has none. */
  getPathForFile: (file: File) => string;
  
  // Preferences
  getPreferences: () => Promise<any>;
  setPreferences: (prefs: any) => Promise<void>;
  getDataLocations: () => Promise<{ defaults: { databaseUrl: string; gitProjectsRoot: string }; active: { databaseUrl: string; gitProjectsRoot: string } | null }>;
  relaunchApp: () => Promise<void>;
  
  // Backend operations
  getBackendStatus: () => Promise<{ running: boolean; port?: number; pid?: number }>;
  
  // Store operations
  getStoreValue: (key: string) => Promise<any>;
  setStoreValue: (key: string, value: any) => Promise<void>;
  
  // Events
  onProjectOpened: (callback: (event: unknown, path: string) => void) => () => void;
  onBackendLog: (callback: (event: unknown, entry: BackendLogEntry) => void) => () => void;

  // Backend console log (Settings > Console Log)
  getBackendLog: () => Promise<BackendLogEntry[]>;
  clearBackendLog: () => Promise<void>;
  /** Save the log through a save dialog; resolves like the other save dialogs */
  saveBackendLog: () => Promise<{ canceled: boolean; filePath?: string }>;
  /** Open the folder holding backend.log; resolves to '' on success or an error message */
  openBackendLogFolder: () => Promise<string>;
  
  // Menu events
  onMenuNewProject: (callback: () => void) => () => void;
  onMenuOpenProject: (callback: () => void) => () => void;
  onMenuSettings: (callback: () => void) => () => void;
  onMenuHelpDocumentation: (callback: () => void) => () => void;
  
  // For Help View
  listDocs: () => Promise<DocFile[]>;
  readDocContent: (fileName: string) => Promise<string>;
  readDocImage: (imageName: string) => Promise<string>;
  
  // Dependency checker (Pandoc, Tectonic, ...)
  checkDependencies: () => Promise<DependencyStatus[]>;
  openInstallUrl: (url: string) => Promise<void>;
  
  // File watching: the main process watches the open project and sends batches of
  // changed paths. Returns a function that removes this subscription.
  watchProject: (callback: (change: FileChangeEvent) => void) => () => void;
  
  // Graph operations (new)
  updateNodeMetadata: (filePath: string, metadataChanges: Record<string, any>) => Promise<void>;
  loadGraphData: () => Promise<{ nodes: any[], edges: any[] }>;
  createNodeFile: (initialNodeData: Partial<any>) => Promise<any | null>;
  deleteNodeFile: (relativeFilePath: string) => Promise<void>;
  createNodeFromTemplateFile: (args: { templateRelativePath: string, newNodeName: string, newParentRelativePath: string, initialMetadata: Record<string, any> }) => Promise<any>;
}
