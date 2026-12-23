import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { GitBranch, GitCommit, Plus, RefreshCw, Upload, Download, Eye, X } from 'lucide-react';
import {
  HELP_DOCS, isElectron,
  type GitConflictChoice, type GitFailure, type GitPullResult, type GitSyncStatus,
} from '@verbweaver/shared';
import HelpButton from '../components/HelpButton';
import { api } from '../services/auth';
import { useProjectStore } from '../store/projectStore';
import toast from 'react-hot-toast';
import Editor from '@monaco-editor/react';
import { useThemeStore } from '../store/themeStore';
import ConfirmDialog from '../components/ConfirmDialog';
import PullConflictsDialog from '../components/version/PullConflictsDialog';
import { MergeNotice, RemoteNotice, SyncFailureNotice, type SyncFailure } from '../components/version/SyncNotices';
import { useTabStore } from '../store/tabStore';
import { ipcErrorMessage } from '../utils/ipcError';

/** How often to ask the online copy for changes while the page is open. */
const REMOTE_CHECK_MS = 5 * 60_000;

interface Commit {
  sha: string;
  message: string;
  author: string;
  email?: string;
  date: string;
}

interface Branch {
  name: string;
  is_current: boolean;
  is_remote?: boolean;
}

interface FileChange {
  path: string;
  status: 'added' | 'modified' | 'deleted';
}

export default function VersionControlView() {
  const { currentProject, currentProjectPath } = useProjectStore();
  const { theme } = useThemeStore();
  const [commits, setCommits] = useState<Commit[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [currentBranch, setCurrentBranch] = useState<string>('main');
  const [changes, setChanges] = useState<FileChange[]>([]);
  const [commitMessage, setCommitMessage] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [showNewBranchDialog, setShowNewBranchDialog] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [diffContent, setDiffContent] = useState<string>('');
  const [showDiff, setShowDiff] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [isGitInitialized, setIsGitInitialized] = useState(true);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  // Why Git failed, shown above the page (e.g. Git missing, or a folder owned by another user)
  const [gitError, setGitError] = useState<string | null>(null);


  // The online copy (desktop, #245, #246)
  const navigate = useNavigate();
  const [sync, setSync] = useState<GitSyncStatus | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [lastChecked, setLastChecked] = useState<Date | null>(null);
  const [syncBusy, setSyncBusy] = useState<'pull' | 'push' | 'merge' | null>(null);
  const [syncFailure, setSyncFailure] = useState<SyncFailure | null>(null);
  const [pullConflicts, setPullConflicts] = useState<Extract<GitPullResult, { status: 'conflicts' }> | null>(null);
  const [cancelMergeOpen, setCancelMergeOpen] = useState(false);
  const isMerging = Boolean(sync?.merge);
  const projectPathRef = useRef(currentProjectPath);
  projectPathRef.current = currentProjectPath;
  const syncRequest = useRef(0);

  /** Compare with the online copy; with `fetch`, ask it for changes first. Runs beside
   *  loadGitStatus, so a slow connection never holds up the rest of the page. */
  const loadSyncStatus = useCallback(async (fetch: boolean) => {
    if (!isElectron() || !currentProjectPath || !window.electronAPI) return;
    const request = ++syncRequest.current;
    const isCurrent = () => projectPathRef.current === currentProjectPath && syncRequest.current === request;
    if (fetch) setIsChecking(true);
    try {
      const status = await window.electronAPI.gitSyncStatus(currentProjectPath, { fetch });
      if (!isCurrent()) return;
      // Without a fetch there is no news about the connection, so keep the last known error
      setSync((prev) => (fetch ? status : { ...status, fetchError: prev?.fetchError ?? null }));
      if (fetch && !status.fetchError) setLastChecked(new Date());
    } catch (error) {
      console.error('Failed to compare with the online copy:', error);
    } finally {
      if (isCurrent()) setIsChecking(false);
    }
  }, [currentProjectPath]);

  const refresh = async () => {
    await Promise.all([loadGitStatus(), loadSyncStatus(false)]);
    await loadSyncStatus(true);
  };

  useEffect(() => {
    if (currentProject || currentProjectPath) {
      loadGitStatus();
    }
  }, [currentProject, currentProjectPath]);

  useEffect(() => {
    setSync(null);
    setLastChecked(null);
    setSyncFailure(null);
    setPullConflicts(null);
    setSelectedFiles(new Set());
    loadSyncStatus(false).then(() => loadSyncStatus(true));
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') loadSyncStatus(true);
    }, REMOTE_CHECK_MS);
    return () => clearInterval(timer);
  }, [loadSyncStatus]);

  /** Show the changed files, and untick any that are no longer among them (#247). */
  const showChanges = (list: FileChange[]) => {
    setChanges(list);
    const paths = new Set(list.map((change) => change.path));
    setSelectedFiles((prev) => new Set([...prev].filter((path) => paths.has(path))));
  };

  /** Reload the page's local information after an action. */
  const reloadLocal = () => Promise.all([loadGitStatus(), loadSyncStatus(false)]);

  const loadGitStatus = async () => {
    if (isElectron() && currentProjectPath && window.electronAPI) {
      // For Electron, use actual Git commands. Load each part separately so one failing command
      // doesn't blank the others, and show any failure instead of an empty page.
      setIsLoading(true);
      try {
        const api = window.electronAPI;
        const [status, branchList, commitList] = await Promise.allSettled([
          api.gitStatus(currentProjectPath),
          api.gitGetBranches(currentProjectPath),
          api.gitGetCommits(currentProjectPath, 50),
        ]);

        showChanges(status.status === 'fulfilled' ? status.value.changes || [] : []);
        if (branchList.status === 'fulfilled') {
          setBranches(branchList.value);
          const current = branchList.value.find((b: Branch) => b.is_current);
          if (current) setCurrentBranch(current.name);
        } else {
          setBranches([]);
        }
        setCommits(commitList.status === 'fulfilled' ? commitList.value : []);

        const failures = [status, branchList, commitList]
          .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
          .map((r) => ipcErrorMessage(r.reason));
        if (failures.some((m) => /not a git repository/i.test(m))) {
          setIsGitInitialized(false);
          setGitError(null);
        } else {
          setIsGitInitialized(true);
          const message = failures[0] ?? null;
          if (message) {
            console.error('Failed to load git status:', failures);
            if (message !== gitError) toast.error('Version Control could not read this project\'s history');
          }
          setGitError(message);
        }
      } finally {
        setIsLoading(false);
      }
      return;
    }

    if (!isElectron() && currentProject) {
      setIsLoading(true);
      try {
        // Load branches
        const branchesRes = await api.get('/git/branches');
        setBranches(branchesRes.data);
        const current = branchesRes.data.find((b: Branch) => b.is_current);
        if (current) setCurrentBranch(current.name);

        // Load commits
        const commitsRes = await api.get('/git/commits');
        setCommits(commitsRes.data);

        // Load changes
        const changesRes = await api.get('/git/status');
        showChanges(changesRes.data.changes || []);
      } catch (error) {
        console.error('Failed to load git status:', error);
      } finally {
        setIsLoading(false);
      }
    }
  };

  const handleCommit = async () => {
    if (!commitMessage.trim() || selectedFiles.size === 0) return;

    try {
      if (isElectron() && currentProjectPath && window.electronAPI) {
        await window.electronAPI.gitCommit(
          currentProjectPath, 
          commitMessage, 
          Array.from(selectedFiles)
        );
        setCommitMessage('');
        setSelectedFiles(new Set());
        await reloadLocal();
        toast.success('Changes committed successfully');
      } else if (currentProject) {
        await api.post('/git/commit', {
          message: commitMessage,
          files: Array.from(selectedFiles)
        });
        setCommitMessage('');
        setSelectedFiles(new Set());
        await reloadLocal();
        toast.success('Changes committed successfully');
      }
    } catch (error) {
      console.error('Failed to commit:', error);
      toast.error(`Failed to commit changes: ${ipcErrorMessage(error)}`);
      reloadLocal(); // the list may be out of date, e.g. a ticked file was deleted
    }
  };

  // Keyboard shortcuts: Ctrl+R to refresh, Ctrl+Enter to commit (when message and files present)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        refresh();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (commitMessage.trim() && selectedFiles.size > 0 && !isMerging) {
          e.preventDefault();
          handleCommit();
        }
        return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commitMessage, selectedFiles, isMerging, currentProjectPath, currentProject]);

  const allSelected = changes.length > 0 && changes.every((change) => selectedFiles.has(change.path));
  const toggleAll = () => setSelectedFiles(new Set(allSelected ? [] : changes.map((change) => change.path)));

  const handleFileToggle = (path: string) => {
    const newSelected = new Set(selectedFiles);
    if (newSelected.has(path)) {
      newSelected.delete(path);
    } else {
      newSelected.add(path);
    }
    setSelectedFiles(newSelected);
  };

  /** Run a pull, push or merge step, keeping its buttons busy and the page up to date. */
  const runSync = async <T extends { status: string }>(
    kind: 'pull' | 'push' | 'merge',
    title: string,
    step: () => Promise<T | GitFailure>,
  ): Promise<T | null> => {
    setSyncBusy(kind);
    setSyncFailure(null);
    try {
      const result = await step();
      await reloadLocal();
      if (result.status === 'failed') {
        setSyncFailure({ ...(result as GitFailure), title });
        return null;
      }
      return result as T;
    } catch (error) {
      console.error(`${title}:`, error);
      setSyncFailure({ status: 'failed', title, message: ipcErrorMessage(error) });
      return null;
    } finally {
      setSyncBusy(null);
    }
  };

  const handlePush = async () => {
    const electron = window.electronAPI;
    if (isElectron() && currentProjectPath && electron) {
      const result = await runSync('push', 'Push failed', () => electron.gitPush(currentProjectPath));
      if (result) toast.success(result.status === 'upToDate' ? 'Nothing new to push' : 'Successfully pushed to remote');
      return;
    }
    if (!currentProject) return;
    try {
      await api.post('/git/push');
      toast.success('Successfully pushed to remote');
    } catch (error) {
      console.error('Failed to push:', error);
      toast.error('Failed to push changes. Make sure you have a remote configured.');
    }
  };

  const handlePullResult = (result: GitPullResult | null) => {
    if (!result) return;
    setPullConflicts(result.status === 'conflicts' ? result : null);
    if (result.status === 'updated') toast.success('Successfully pulled from remote');
    else if (result.status === 'upToDate') toast.success('Already up to date');
  };

  const handlePull = async () => {
    const electron = window.electronAPI;
    if (isElectron() && currentProjectPath && electron) {
      handlePullResult(await runSync<GitPullResult>('pull', 'Pull failed', () => electron.gitPull(currentProjectPath)));
      return;
    }
    if (!currentProject) return;
    try {
      await api.post('/git/pull');
      await reloadLocal();
      toast.success('Successfully pulled from remote');
    } catch (error) {
      console.error('Failed to pull:', error);
      toast.error('Failed to pull changes. Make sure you have a remote configured.');
    }
  };

  const handleResolve = async (choices: Record<string, GitConflictChoice>) => {
    const electron = window.electronAPI;
    if (!pullConflicts || !currentProjectPath || !electron) return;
    const { head, upstream } = pullConflicts;
    const result = await runSync<GitPullResult>('pull', 'Pull failed', () =>
      electron.gitResolvePull(currentProjectPath, { head, upstream, choices }));
    setPullConflicts(null);
    handlePullResult(result);
  };

  const handleFinishMerge = async () => {
    const electron = window.electronAPI;
    if (!currentProjectPath || !electron) return;
    if (await runSync('merge', 'The merge is not finished', () => electron.gitFinishMerge(currentProjectPath))) {
      toast.success('Merge finished');
    }
  };

  const handleCancelMerge = async () => {
    setCancelMergeOpen(false);
    const electron = window.electronAPI;
    if (!currentProjectPath || !electron) return;
    if (await runSync('merge', 'The merge could not be cancelled', () => electron.gitAbortMerge(currentProjectPath))) {
      toast.success('Merge cancelled');
    }
  };

  const openInEditor = (projectRelative: string) => {
    const path = `${currentProjectPath}/${projectRelative}`.replace(/\\/g, '/');
    navigate(useTabStore.getState().openFileInTab(path));
  };

  const handleCreateBranch = async () => {
    if (!newBranchName.trim()) return;

    try {
      if (isElectron() && currentProjectPath && window.electronAPI) {
        await window.electronAPI.gitCreateBranch(currentProjectPath, newBranchName);
        setNewBranchName('');
        setShowNewBranchDialog(false);
        await reloadLocal();
        toast.success(`Created and switched to branch "${newBranchName}"`);
      } else if (currentProject) {
        await api.post('/git/branch', { name: newBranchName });
        setNewBranchName('');
        setShowNewBranchDialog(false);
        await reloadLocal();
        toast.success(`Created and switched to branch "${newBranchName}"`);
      }
    } catch (error) {
      console.error('Failed to create branch:', error);
      toast.error('Failed to create branch');
    }
  };

  const handleSwitchBranch = async (branchName: string) => {
    if (branchName === currentBranch) return;

    try {
      if (isElectron() && currentProjectPath && window.electronAPI) {
        await window.electronAPI.gitSwitchBranch(currentProjectPath, branchName);
        await reloadLocal();
        toast.success(`Switched to branch "${branchName}"`);
      } else if (currentProject) {
        await api.post('/git/checkout', { branch: branchName });
        await reloadLocal();
        toast.success(`Switched to branch "${branchName}"`);
      }
    } catch (error) {
      console.error('Failed to switch branch:', error);
      toast.error('Failed to switch branch. Make sure you have no uncommitted changes.');
    }
  };

  const handleViewDiff = async (filePath?: string) => {
    try {
      if (isElectron() && currentProjectPath && window.electronAPI) {
        const diff = await window.electronAPI.gitGetDiff(currentProjectPath, filePath);
        setDiffContent(diff || 'No changes');
        setSelectedFile(filePath || null);
        setShowDiff(true);
      }
    } catch (error) {
      console.error('Failed to get diff:', error);
      toast.error('Failed to get diff');
    }
  };

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    return date.toLocaleDateString() + ' ' + date.toLocaleTimeString();
  };

  const handleInitGit = async () => {
    if (!currentProjectPath || !window.electronAPI) return;
    
    try {
      setIsLoading(true);
      await window.electronAPI.gitInit(currentProjectPath);
      
      // Create initial commit
      await window.electronAPI.gitCommit(
        currentProjectPath,
        'Initial commit',
        ['.']
      );
      
      setIsGitInitialized(true);
      await reloadLocal();
      toast.success('Git repository initialized');
    } catch (error) {
      console.error('Failed to initialize git:', error);
      toast.error('Failed to initialize Git repository');
    } finally {
      setIsLoading(false);
    }
  };

  if (!currentProject && !currentProjectPath) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <div className="text-center">
          <h2 className="text-2xl font-bold mb-4">No Project Selected</h2>
          <p className="text-muted-foreground">
            Please select or create a project to view version control
          </p>
        </div>
      </div>
    );
  }

  // Show Git initialization prompt if not initialized
  if (isElectron() && !isGitInitialized) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <div className="text-center max-w-md">
          <GitBranch className="w-16 h-16 text-muted-foreground mx-auto mb-4" />
          <h2 className="text-2xl font-bold mb-4">Git Not Initialized</h2>
          <p className="text-muted-foreground mb-6">
            This project doesn't have a Git repository yet. Initialize Git to start tracking changes and using version control features.
          </p>
          <button
            onClick={handleInitGit}
            disabled={isLoading}
            className="px-6 py-2 bg-primary text-primary-foreground rounded-md hover:bg-primary/90 disabled:opacity-50"
          >
            {isLoading ? 'Initializing...' : 'Initialize Git Repository'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      {gitError && (
        <div role="alert" className="m-4 mb-0 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm">
          <p className="font-medium text-destructive">Version Control can&apos;t read this project&apos;s history</p>
          <p className="mt-1 whitespace-pre-wrap break-words font-mono text-xs text-foreground">{gitError}</p>
        </div>
      )}
      {syncFailure && <SyncFailureNotice failure={syncFailure} onDismiss={() => setSyncFailure(null)} />}
      {sync?.merge && (
        <MergeNotice
          conflicts={sync.merge.conflicts}
          busy={syncBusy !== null}
          onOpen={openInEditor}
          onFinish={handleFinishMerge}
          onCancel={() => setCancelMergeOpen(true)}
        />
      )}
    <div className="flex-1 min-h-0 flex">
      {/* Left Panel - Changes */}
      <div className="w-80 border-r bg-background p-4 overflow-y-auto">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-lg font-semibold">Changes</h3>
          <button
            onClick={refresh}
            disabled={isLoading || isChecking}
            title="Refresh and check for new versions"
            aria-label="Refresh"
            className="p-2 hover:bg-accent rounded-md transition-colors"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading || isChecking ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {changes.length === 0 ? (
          <p className="text-muted-foreground text-sm">No changes to commit</p>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">{selectedFiles.size} of {changes.length} selected</span>
              <button
                onClick={toggleAll}
                disabled={isMerging}
                className="px-2 py-1 border rounded hover:bg-accent disabled:opacity-50"
              >
                {allSelected ? 'Clear All' : 'Select All'}
              </button>
            </div>
            {changes.map((change) => (
              <div
                key={change.path}
                className="flex items-center gap-2 p-2 hover:bg-accent rounded"
              >
                <input
                  type="checkbox"
                  checked={selectedFiles.has(change.path)}
                  onChange={() => handleFileToggle(change.path)}
                  aria-label={change.path}
                  className="rounded"
                />
                <span className="flex-1 text-sm truncate" title={change.path}>{change.path}</span>
                <span className={`text-xs px-1 rounded ${
                  change.status === 'added' ? 'bg-green-500/20 text-green-500' :
                  change.status === 'deleted' ? 'bg-red-500/20 text-red-500' :
                  'bg-yellow-500/20 text-yellow-500'
                }`}>
                  {change.status}
                </span>
                {isElectron() && (
                  <button
                    onClick={() => handleViewDiff(change.path)}
                    className="p-1 hover:bg-muted rounded"
                    title="View diff"
                  >
                    <Eye className="h-3 w-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="mt-4 space-y-2">
          <textarea
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder="Commit message..."
            className="w-full p-2 border rounded-md bg-background resize-none h-20"
          />
          <button
            onClick={handleCommit}
            disabled={!commitMessage.trim() || selectedFiles.size === 0 || isMerging}
            className="w-full py-2 bg-primary text-primary-foreground rounded-md hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Commit {selectedFiles.size > 0 && `(${selectedFiles.size})`}
          </button>
        </div>

        <div className="mt-4 flex gap-2">
          <button
            onClick={handlePush}
            disabled={syncBusy !== null || isMerging}
            className="flex-1 py-2 flex items-center justify-center gap-2 bg-secondary text-secondary-foreground rounded-md hover:bg-secondary/80 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Upload className={`h-4 w-4 ${syncBusy === 'push' ? 'animate-pulse' : ''}`} />
            Push{sync && sync.ahead > 0 ? ` (${sync.ahead})` : ''}
          </button>
          <button
            onClick={handlePull}
            disabled={syncBusy !== null || isMerging}
            className="flex-1 py-2 flex items-center justify-center gap-2 bg-secondary text-secondary-foreground rounded-md hover:bg-secondary/80 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Download className={`h-4 w-4 ${syncBusy === 'pull' ? 'animate-pulse' : ''}`} />
            Pull{sync && sync.behind > 0 ? ` (${sync.behind})` : ''}
          </button>
          <button
            onClick={() => setResetConfirmOpen(true)}
            disabled={isMerging}
            className="flex-1 py-2 flex items-center justify-center gap-2 bg-destructive text-destructive-foreground rounded-md hover:bg-destructive/90 disabled:opacity-50 disabled:cursor-not-allowed"
            title="Discard all uncommitted changes"
          >
            Reset
          </button>
        </div>
      </div>

      {/* Right Panel - History */}
      <div className="flex-1 p-6 overflow-y-auto">
        <div className="mb-6">
          <div className="flex items-center gap-1 mb-2">
            <h2 className="text-2xl font-bold">Version Control</h2>
            <HelpButton doc={HELP_DOCS.VERSION_CONTROL} label="Version Control" />
          </div>
          <div className="flex items-center gap-2 text-muted-foreground">
            <GitBranch className="h-4 w-4" />
            <span>{currentBranch}</span>
          </div>
          {currentProjectPath && (
            <p className="text-sm text-muted-foreground mt-2">
              Project: <code className="bg-muted px-1 rounded">{currentProjectPath}</code>
            </p>
          )}
        </div>

        {sync && (
          <RemoteNotice
            sync={sync}
            checking={isChecking}
            lastChecked={lastChecked}
            busy={syncBusy !== null}
            onPull={handlePull}
          />
        )}

        <div className="mb-6">
          <h3 className="text-lg font-semibold mb-3">Branches</h3>
          <div className="flex flex-wrap gap-2">
            {branches.filter(b => !b.is_remote).map((branch) => (
              <button
                key={branch.name}
                onClick={() => handleSwitchBranch(branch.name)}
                disabled={isMerging}
                className={`px-3 py-1 rounded-md text-sm transition-colors ${
                  branch.is_current
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-secondary text-secondary-foreground hover:bg-secondary/80'
                }`}
              >
                {branch.name}
              </button>
            ))}
            <button 
              onClick={() => setShowNewBranchDialog(true)}
              disabled={isMerging}
              className="px-3 py-1 rounded-md text-sm border border-dashed hover:bg-accent flex items-center gap-1"
            >
              <Plus className="h-3 w-3" />
              New Branch
            </button>
          </div>
          
          {branches.some(b => b.is_remote) && (
            <div className="mt-3">
              <p className="text-sm text-muted-foreground mb-2">Remote branches:</p>
              <div className="flex flex-wrap gap-2">
                {branches.filter(b => b.is_remote).map((branch) => (
                  <span
                    key={branch.name}
                    className="px-3 py-1 rounded-md text-sm bg-muted text-muted-foreground"
                  >
                    origin/{branch.name}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        <div>
          <h3 className="text-lg font-semibold mb-3">Commit History</h3>
          {commits.length === 0 ? (
            <p className="text-muted-foreground">No commits yet</p>
          ) : (
            <div className="space-y-3">
              {commits.map((commit) => (
                <div key={commit.sha} className="p-4 bg-card rounded-lg border hover:bg-accent/50 transition-colors">
                  <div className="flex items-start justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <GitCommit className="h-4 w-4 text-muted-foreground" />
                      <code className="text-xs text-muted-foreground">{commit.sha.slice(0, 7)}</code>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground">{formatDate(commit.date)}</span>
                      {isElectron() ? (
                        <button
                          onClick={async () => {
                            if (!currentProjectPath || !window.electronAPI) return;
                            try {
                              await window.electronAPI.gitRevert(currentProjectPath, commit.sha);
                              await reloadLocal();
                              toast.success(`Reverted commit ${commit.sha.slice(0,7)}`);
                            } catch (error) {
                              console.error('Failed to revert commit:', error);
                              toast.error(`Failed to revert commit: ${ipcErrorMessage(error)}`);
                            }
                          }}
                          disabled={isMerging}
                          className="text-xs px-2 py-1 border rounded hover:bg-accent disabled:opacity-50"
                          title="Revert this commit"
                        >
                          Revert
                        </button>
                      ) : (
                        <button
                          onClick={async () => {
                            if (!currentProject) return;
                            try {
                              await api.post(`/git/projects/${currentProject.id}/revert`, { sha: commit.sha });
                              await reloadLocal();
                              toast.success(`Reverted commit ${commit.sha.slice(0,7)}`);
                            } catch (error) {
                              console.error('Failed to revert commit:', error);
                              toast.error('Failed to revert commit');
                            }
                          }}
                          className="text-xs px-2 py-1 border rounded hover:bg-accent"
                          title="Revert this commit"
                        >
                          Revert
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-sm font-medium mb-1">{commit.message}</p>
                  <p className="text-xs text-muted-foreground">by {commit.author}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* New Branch Dialog */}
      {showNewBranchDialog && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-background p-6 rounded-lg shadow-lg w-96">
            <h3 className="text-lg font-semibold mb-4">Create New Branch</h3>
            <input
              type="text"
              value={newBranchName}
              onChange={(e) => setNewBranchName(e.target.value)}
              placeholder="Branch name..."
              className="w-full p-2 border rounded-md bg-background mb-4"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleCreateBranch();
                if (e.key === 'Escape') setShowNewBranchDialog(false);
              }}
            />
            <div className="flex gap-2">
              <button
                onClick={handleCreateBranch}
                disabled={!newBranchName.trim()}
                className="flex-1 py-2 bg-primary text-primary-foreground rounded-md hover:bg-primary/90 disabled:opacity-50"
              >
                Create Branch
              </button>
              <button
                onClick={() => setShowNewBranchDialog(false)}
                className="flex-1 py-2 bg-secondary text-secondary-foreground rounded-md hover:bg-secondary/80"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Diff Viewer */}
      {showDiff && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-background rounded-lg shadow-lg w-4/5 h-4/5 flex flex-col">
            <div className="flex items-center justify-between p-4 border-b">
              <h3 className="text-lg font-semibold">
                {selectedFile ? `Diff: ${selectedFile}` : 'All Changes'}
              </h3>
              <button
                onClick={() => setShowDiff(false)}
                className="p-1 hover:bg-accent rounded"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 overflow-hidden">
              <Editor
                value={diffContent}
                language="diff"
                theme={theme === 'dark' ? 'vs-dark' : 'light'}
                options={{
                  readOnly: true,
                  minimap: { enabled: false },
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                }}
              />
            </div>
          </div>
        </div>
      )}

      {pullConflicts && (
        <PullConflictsDialog
          conflicts={pullConflicts.conflicts}
          busy={syncBusy !== null}
          onResolve={handleResolve}
          onCancel={() => setPullConflicts(null)}
        />
      )}

      <ConfirmDialog
        isOpen={cancelMergeOpen}
        title="Cancel merge"
        message="This puts your files back as they were before the pull. Any edits you made to the conflicting files since then are lost."
        confirmLabel="Cancel Merge"
        cancelLabel="Keep Merging"
        onConfirm={handleCancelMerge}
        onCancel={() => setCancelMergeOpen(false)}
      />

      {/* Reset confirmation dialog */}
      {true && (
        <ConfirmDialog
          isOpen={resetConfirmOpen}
          title="Reset uncommitted changes"
          message="This will discard ALL uncommitted changes and delete untracked files. This action cannot be undone."
          confirmLabel="Reset"
          cancelLabel="Cancel"
          onConfirm={async () => {
            setResetConfirmOpen(false);
            try {
              if (isElectron() && currentProjectPath && window.electronAPI) {
                await window.electronAPI.gitResetHard(currentProjectPath);
              } else if (currentProject) {
                await api.post(`/git/projects/${currentProject.id}/reset/hard`);
              }
              await reloadLocal();
              toast.success('Uncommitted changes discarded');
            } catch (error) {
              console.error('Failed to reset changes:', error);
              toast.error(`Failed to reset changes: ${ipcErrorMessage(error)}`);
            }
          }}
          onCancel={() => setResetConfirmOpen(false)}
        />
      )}
    </div>
    </div>
  );
} 