/**
 * Keeping a project in step with its online copy: checking for changes, pull, push, and merges
 * with conflicts (#245, #246).
 *
 * A pull that conflicts is undone straight away, so conflict markers only ever reach a page when
 * the user chose to edit it by hand. That choice is the one case that leaves a merge open.
 */
import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { join } from 'path';
import type {
  GitConflict, GitFailure, GitMergeResult, GitPullResult, GitPushResult, GitResolveRequest,
  GitSyncOptions, GitSyncStatus,
} from '@verbweaver/shared';
import { runGit, gitErrorMessage, gitRepoInfo, type GitResult } from './git';

const CHECK_TIMEOUT_MS = 30_000;
const TRANSFER_TIMEOUT_MS = 5 * 60_000;

const MERGE_OPEN =
  'You are still combining changes from a pull. Open Version Control and choose Finish or Undo Pull first.';

// ---------------------------------------------------------------------------
// Queues

const queues = new Map<string, Promise<unknown>>();

function enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(task, task);
  queues.set(key, run.catch(() => undefined));
  return run;
}

/** Run git work that changes files or commits, one at a time per project. */
export function withRepo<T>(projectPath: string, task: () => Promise<T>): Promise<T> {
  return enqueue(projectPath, task);
}

/** Network work has its own queue, so a slow check never holds up a commit. Take it inside
 *  withRepo, never the other way round. */
function withRemote<T>(projectPath: string, task: () => Promise<T>): Promise<T> {
  return enqueue(`${projectPath}\0remote`, task);
}

/** Keep a merge that may be undone again out of sight of syncStatus. Take it inside withRepo. */
function outOfSight<T>(projectPath: string, task: () => Promise<T>): Promise<T> {
  return enqueue(`${projectPath}\0merge`, task);
}

// ---------------------------------------------------------------------------
// Repository state

const text = (r: GitResult) => r.stdout.toString('utf8').trim();

interface Repo {
  root: string;
  gitDir: string;
  /** The project folder relative to the root, e.g. "novel/"; empty at the root */
  prefix: string;
}

async function openRepo(projectPath: string): Promise<Repo> {
  const info = await gitRepoInfo(projectPath);
  if (!info.inRepo) throw new Error(gitErrorMessage(info.result, projectPath, 'Git'));
  const root = await runGit(projectPath, ['rev-parse', '--show-toplevel']);
  const gitDir = await runGit(projectPath, ['rev-parse', '--absolute-git-dir']);
  return { root: text(root), gitDir: text(gitDir), prefix: info.prefix };
}

const mergeOpen = (repo: Repo) => existsSync(join(repo.gitDir, 'MERGE_HEAD'));

/** Reject while a merge is waiting to be finished: Git would fail, or lose the hand edits. */
export async function assertNoMerge(projectPath: string): Promise<void> {
  const r = await runGit(projectPath, ['rev-parse', '--absolute-git-dir']);
  if (r.code === 0 && existsSync(join(text(r), 'MERGE_HEAD'))) throw new Error(MERGE_OPEN);
}

async function currentBranch(root: string): Promise<string | null> {
  const r = await runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return r.code === 0 ? text(r) : null;
}

async function hasRef(root: string, ref: string): Promise<boolean> {
  return (await runGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).code === 0;
}

interface Tracking {
  /** Whether the branch is set up to follow an online branch */
  configured: boolean;
  /** The online branch's ref here, or null if there is none (yet) */
  ref: string | null;
  /** The remote to use when nothing is configured: the only one, or "origin" */
  remote: string | null;
  hasRemotes: boolean;
}

async function tracking(root: string, branch: string): Promise<Tracking> {
  const remotes = text(await runGit(root, ['remote'])).split('\n').filter(Boolean);
  const remote = remotes.length === 1 ? remotes[0] : remotes.includes('origin') ? 'origin' : null;
  const base = { remote, hasRemotes: remotes.length > 0 };
  const upstream = await runGit(root, ['rev-parse', '--symbolic-full-name', '@{upstream}']);
  if (upstream.code === 0 && text(upstream)) return { ...base, configured: true, ref: text(upstream) };
  const configured = (await runGit(root, ['config', '--get', `branch.${branch}.merge`])).code === 0;
  // Not connected, but the remote has a branch of the same name: treat that as the online copy
  const guess = remote ? `refs/remotes/${remote}/${branch}` : null;
  return { ...base, configured, ref: !configured && guess && (await hasRef(root, guess)) ? guess : null };
}

async function countCommits(root: string, range: string): Promise<number> {
  const r = await runGit(root, ['rev-list', '--count', range]);
  return r.code === 0 ? Number(text(r)) || 0 : 0;
}

async function aheadBehind(root: string, ref: string): Promise<{ ahead: number; behind: number }> {
  if (!(await hasRef(root, 'HEAD'))) return { ahead: 0, behind: await countCommits(root, ref) };
  return {
    ahead: await countCommits(root, `${ref}..HEAD`),
    behind: await countCommits(root, `HEAD..${ref}`),
  };
}

/** The project files that pulling `ref` would change, and those that would conflict. Changes no files. */
async function previewPull(repo: Repo, ref: string): Promise<{ incoming: string[]; willConflict: string[] }> {
  const inProject = (r: GitResult) => r.stdout.toString('utf8').split('\0')
    .filter((p) => p && p.startsWith(repo.prefix)).map((p) => p.slice(repo.prefix.length));
  if (!(await hasRef(repo.root, 'HEAD'))) return { incoming: [], willConflict: [] };
  const changed = await runGit(repo.root, ['diff', '--name-only', '--no-renames', '-z', `HEAD...${ref}`]);
  const merged = await runGit(repo.root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', 'HEAD', ref]);
  return {
    incoming: changed.code === 0 ? inProject(changed) : [],
    // 1 means conflicts; the first entry is the merged tree, not a file
    willConflict: merged.code === 1 ? inProject(merged).filter((p) => !/^[0-9a-f]{40,64}$/.test(p)) : [],
  };
}

/** Files with unresolved conflicts, by path from the root, with the stages Git has for each
 *  (1 = common ancestor, 2 = mine, 3 = theirs). */
async function unmergedStages(root: string): Promise<Map<string, Set<string>>> {
  const r = await runGit(root, ['ls-files', '--unmerged', '-z']);
  const files = new Map<string, Set<string>>();
  for (const entry of r.stdout.toString('utf8').split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t'); // "<mode> <sha> <stage>\t<path>"
    const file = entry.slice(tab + 1);
    if (!files.has(file)) files.set(file, new Set());
    files.get(file)!.add(entry.slice(0, tab).split(' ')[2]);
  }
  return files;
}

async function isTextStage(root: string, stage: string, file: string): Promise<boolean> {
  const r = await runGit(root, ['cat-file', 'blob', `:${stage}:${file}`]);
  return r.code === 0 && !r.stdout.subarray(0, 8000).includes(0);
}

/** Whether the file still has the lines Git adds around two versions of the same text. */
async function hasMarkers(root: string, file: string): Promise<boolean> {
  const content = await readFile(join(root, file), 'utf8').catch(() => '');
  return /^(<{7}|>{7})( |\r?$)/m.test(content);
}

async function listConflicts(repo: Repo): Promise<GitConflict[]> {
  const conflicts: GitConflict[] = [];
  for (const [file, stages] of await unmergedStages(repo.root)) {
    const mine = stages.has('2');
    const theirs = stages.has('3');
    if (!mine && !theirs) continue; // the old name of a file both sides renamed; nothing to choose
    const inProject = file.startsWith(repo.prefix);
    conflicts.push({
      repoPath: file,
      projectPath: inProject ? file.slice(repo.prefix.length) : null,
      deletedBy: !mine ? 'me' : !theirs ? 'them' : null,
      canEdit: inProject && mine && theirs &&
        (await isTextStage(repo.root, '2', file)) && (await isTextStage(repo.root, '3', file)),
      unsettled: await hasMarkers(repo.root, file),
    });
  }
  return conflicts;
}

// ---------------------------------------------------------------------------
// Messages

const fail = (message: string, details?: string): GitFailure =>
  ({ status: 'failed', message, ...(details?.trim() ? { details: details.trim() } : {}) });

function remoteFailure(r: GitResult, root: string, what: string): GitFailure {
  const err = r.stderr;
  if (r.spawnError || /dubious ownership/i.test(err)) return fail(gitErrorMessage(r, root, what));
  if (r.timedOut) return fail('The online copy took too long to answer. Check your internet connection and try again.', err);
  if (/Host key verification failed/i.test(err)) {
    return fail('Git does not recognise the server yet. Connect to it once with Git in a terminal, then try again.', err);
  }
  if (/Authentication failed|could not read (Username|Password)|Permission denied|terminal prompts disabled|Invalid username or|returned error: 40[13]/i.test(err)) {
    return fail('Git could not sign in to the online copy. Check that Git on this computer is signed in and that you have access to the project.', err);
  }
  if (/Could not resolve host|Network is unreachable|No route to host|Connection (timed out|refused|reset)|Failed to connect|Couldn't connect|Operation timed out/i.test(err)) {
    return fail('Could not reach the online copy. Check your internet connection and try again.', err);
  }
  if (/Repository not found|does not appear to be a git repository|repository .* (not found|does not exist)/i.test(err)) {
    return fail('The online copy was not found. It may have been moved or deleted, or you may not have access to it.', err);
  }
  return fail(gitErrorMessage(r, root, what));
}

/** The files Git lists, indented, under "... would be overwritten by ...". */
function overwrittenFiles(stderr: string): string[] {
  return stderr.split('\n').filter((l) => /^\s+\S/.test(l)).map((l) => l.trim());
}

function mergeFailure(r: GitResult, root: string): GitFailure {
  const err = r.stderr;
  if (/would be overwritten by merge|would be removed by merge/i.test(err)) {
    const files = overwrittenFiles(err);
    return fail(
      'You have changes that are not committed yet in files that the pull would update. ' +
        `Commit them, then pull again. Nothing was changed.${files.length ? `\n\n${files.join('\n')}` : ''}`,
      err,
    );
  }
  if (/unrelated histories/i.test(err)) {
    return fail('This project and its online copy have no history in common, so they cannot be combined. Check that the project is connected to the right online copy.', err);
  }
  if (/tell me who you are|unable to auto-detect email|empty ident/i.test(err)) return fail(noIdentity, err);
  return fail(gitErrorMessage(r, root, 'Git merge'));
}

const noIdentity =
  'Git needs your name and email before it can save versions. Run these in a terminal, then try again:\n\n' +
  'git config --global user.name "Your Name"\ngit config --global user.email "you@example.com"';

const noBranch = 'You are looking at an old version rather than a branch. Switch to a branch first.';
const noRemote = 'This project is not connected to an online copy, so there is nowhere to pull from or push to.';
const manyRemotes = 'This project has several online copies, and this branch is not connected to one of them. Connect it with Git first.';

// ---------------------------------------------------------------------------
// Checking for changes

/** Settings that keep Git from asking for a password, for checks nobody is waiting for. */
async function quietEnv(root: string): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { GIT_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', GCM_INTERACTIVE: 'never' };
  const custom = process.env.GIT_SSH_COMMAND || process.env.GIT_SSH ||
    (await runGit(root, ['config', '--get', 'core.sshCommand'])).code === 0;
  if (!custom) env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes';
  return env;
}

async function fetchRemote(root: string, remote: string | null, background: boolean): Promise<GitResult> {
  return runGit(root, ['fetch', '--quiet', '--no-recurse-submodules', ...(remote ? [remote] : [])], {
    timeoutMs: background ? CHECK_TIMEOUT_MS : TRANSFER_TIMEOUT_MS,
    env: background ? await quietEnv(root) : {},
  });
}

export async function syncStatus(projectPath: string, options: { fetch?: boolean } = {}): Promise<GitSyncStatus> {
  const status: GitSyncStatus = { upstream: null, ahead: 0, behind: 0, incoming: [], willConflict: [], merge: null, fetchError: null };
  if (!(await gitRepoInfo(projectPath)).inRepo) return status; // git:status reports why
  const repo = await openRepo(projectPath);
  const branch = await currentBranch(repo.root);
  if (branch) {
    let track = await tracking(repo.root, branch);
    if (options.fetch && track.hasRemotes && (track.configured || track.remote)) {
      const r = await withRemote(projectPath, () =>
        fetchRemote(repo.root, track.configured ? null : track.remote, true));
      if (r.code !== 0) status.fetchError = remoteFailure(r, repo.root, 'Git fetch').message;
      track = await tracking(repo.root, branch);
    }
    const { ref } = track;
    if (ref) {
      status.upstream = ref.replace(/^refs\/(remotes|heads)\//, '');
      Object.assign(status, await aheadBehind(repo.root, ref));
      if (status.behind > 0) Object.assign(status, await previewPull(repo, ref));
    }
  }
  await outOfSight(projectPath, async () => {
    if (mergeOpen(repo)) status.merge = { conflicts: await listConflicts(repo) };
  });
  return status;
}

// ---------------------------------------------------------------------------
// Pull

/** Merge `commit`, whatever the user's pull and merge settings say. */
function merge(root: string, commit: string, from: string): Promise<GitResult> {
  return runGit(root, [
    '-c', 'merge.autoStash=false', '-c', 'rerere.enabled=false', '-c', 'merge.conflictStyle=merge',
    'merge', '--ff', '--no-edit', '-m', `Merge changes from ${from}`, commit,
  ]);
}

/** Undo an unfinished merge. Returns a failure only if Git could not. */
async function undoMerge(repo: Repo): Promise<GitFailure | null> {
  if (!mergeOpen(repo)) return null;
  const r = await runGit(repo.root, ['merge', '--abort']);
  return r.code === 0 ? null : fail(`The pull could not be undone.\n\n${gitErrorMessage(r, repo.root, 'Git merge --abort')}`);
}

/** Why a pull can't start now, if it can't. */
function busyFailure(repo: Repo): GitFailure | null {
  if (mergeOpen(repo)) return fail(MERGE_OPEN);
  if (['rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some((f) => existsSync(join(repo.gitDir, f)))) {
    return fail('Another Git operation, such as a rebase, is unfinished in this project. Finish or cancel it with the tool you started it in.');
  }
  return null;
}

/** Turn unexpected errors into a failed result, so callers have one shape to handle. */
async function guarded<T>(task: () => Promise<T>): Promise<T | GitFailure> {
  try {
    return await task();
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

export function pull(projectPath: string, options: GitSyncOptions = {}): Promise<GitPullResult> {
  return withRepo(projectPath, () => guarded<GitPullResult>(async () => {
    const repo = await openRepo(projectPath);
    const { root } = repo;
    const busy = busyFailure(repo);
    if (busy) return busy;
    const branch = await currentBranch(root);
    if (!branch) return fail(noBranch);
    let track = await tracking(root, branch);
    if (!track.hasRemotes) return fail(noRemote);
    if (!track.configured && !track.remote) return fail(manyRemotes);

    const fetched = await withRemote(projectPath, () =>
      fetchRemote(root, track.configured ? null : track.remote, Boolean(options.background)));
    if (fetched.code !== 0) return remoteFailure(fetched, root, 'Git fetch');
    track = await tracking(root, branch);
    if (!track.ref) return fail('This branch is not in the online copy yet, so there is nothing to pull. Click Push to upload it.');
    const from = track.ref.replace(/^refs\/(remotes|heads)\//, '');
    if (!track.configured) await runGit(root, ['branch', `--set-upstream-to=${from}`]);
    if ((await aheadBehind(root, track.ref)).behind === 0) return { status: 'upToDate' };

    const head = text(await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']));
    const upstream = text(await runGit(root, ['rev-parse', track.ref]));
    return outOfSight<GitPullResult>(projectPath, async () => {
      const merged = await merge(root, upstream, from);
      if (merged.code === 0) return { status: 'updated' };
      const conflicts = mergeOpen(repo) ? await listConflicts(repo) : [];
      const stuck = await undoMerge(repo);
      if (stuck) return stuck;
      return conflicts.length > 0 ? { status: 'conflicts', head, upstream, conflicts } : mergeFailure(merged, root);
    });
  }));
}

/** Resolve one file to one side; a side without the file means deleting it. */
async function takeSide(root: string, file: string, stages: Set<string>, side: 'mine' | 'theirs'): Promise<void> {
  const steps = stages.has(side === 'mine' ? '2' : '3')
    ? [['checkout', side === 'mine' ? '--ours' : '--theirs', '--', file], ['add', '--force', '--', file]]
    : [['rm', '--quiet', '--force', '--ignore-unmatch', '--', file]];
  for (const args of steps) {
    const r = await runGit(root, ['--literal-pathspecs', ...args]);
    if (r.code !== 0) throw new Error(gitErrorMessage(r, root, `git ${args[0]}`));
  }
}

async function commitMerge(root: string): Promise<GitFailure | null> {
  // "strip" drops the "# Conflicts:" comment Git adds to the message
  const r = await runGit(root, ['commit', '--no-edit', '--cleanup=strip']);
  return r.code === 0 ? null : mergeFailure(r, root);
}

export function resolvePull(projectPath: string, request: GitResolveRequest): Promise<GitPullResult> {
  return withRepo(projectPath, () => guarded<GitPullResult>(async () => {
    const { head, upstream, choices } = request;
    if (![head, upstream].every((sha) => /^[0-9a-f]{40,64}$/i.test(sha))) return fail('Invalid commit');
    const repo = await openRepo(projectPath);
    const { root } = repo;
    const busy = busyFailure(repo);
    if (busy) return busy;
    const changed = fail('The project changed since you pulled. Pull again to see the current differences.');
    if (text(await runGit(root, ['rev-parse', 'HEAD'])) !== head) return changed;

    const branch = await currentBranch(root);
    const ref = branch ? (await tracking(root, branch)).ref : null;
    const merged = await merge(root, upstream, ref?.replace(/^refs\/(remotes|heads)\//, '') ?? 'the online copy');
    if (merged.code === 0) return { status: 'updated' };
    if (!mergeOpen(repo)) return mergeFailure(merged, root);

    try {
      const conflicts = await listConflicts(repo);
      const valid = conflicts.length === Object.keys(choices).length &&
        conflicts.every((c) => ['mine', 'theirs'].includes(choices[c.repoPath]) || (choices[c.repoPath] === 'edit' && c.canEdit));
      if (!valid) return (await undoMerge(repo)) ?? changed;

      for (const [file, stages] of await unmergedStages(root)) {
        const choice = choices[file] ?? 'mine'; // only an old name of a renamed file has no choice
        if (choice !== 'edit') await takeSide(root, file, stages, choice);
      }
      const left = conflicts.filter((c) => choices[c.repoPath] === 'edit');
      if (left.length > 0) return { status: 'merging', conflicts: left };
      const failed = await commitMerge(root);
      if (failed) return (await undoMerge(repo)) ?? failed;
      return { status: 'updated' };
    } catch (e) {
      const stuck = await undoMerge(repo);
      if (stuck) return stuck;
      throw e;
    }
  }));
}

export function finishMerge(projectPath: string): Promise<GitMergeResult> {
  return withRepo(projectPath, () => guarded<GitMergeResult>(async () => {
    const repo = await openRepo(projectPath);
    if (!mergeOpen(repo)) return { status: 'done' };
    const files = [...(await unmergedStages(repo.root)).keys()];
    const unresolved: string[] = [];
    for (const file of files) {
      if (await hasMarkers(repo.root, file)) unresolved.push(file);
    }
    if (unresolved.length > 0) {
      return fail(
        'These pages still have places where you need to choose a version. ' +
          `Open each one in the Editor, make your choices and save it.\n\n${unresolved.join('\n')}`,
      );
    }
    if (files.length > 0) {
      const add = await runGit(repo.root, ['--literal-pathspecs', 'add', '--all', '--force', '--', ...files]);
      if (add.code !== 0) return fail(gitErrorMessage(add, repo.root, 'git add'));
    }
    return (await commitMerge(repo.root)) ?? { status: 'done' };
  }));
}

export function abortMerge(projectPath: string): Promise<GitMergeResult> {
  return withRepo(projectPath, () => guarded<GitMergeResult>(async () =>
    (await undoMerge(await openRepo(projectPath))) ?? { status: 'done' }));
}

// ---------------------------------------------------------------------------
// Push and revert

export function push(projectPath: string, options: GitSyncOptions = {}): Promise<GitPushResult> {
  return withRemote(projectPath, () => guarded<GitPushResult>(async () => {
    const { root } = await openRepo(projectPath);
    const branch = await currentBranch(root);
    if (!branch) return fail(noBranch);
    const track = await tracking(root, branch);
    if (!track.hasRemotes) return fail(noRemote);
    if (!track.configured && !track.remote) return fail(manyRemotes);
    if (!(await hasRef(root, 'HEAD'))) return fail('There is nothing to push yet. Commit something first.');

    // A branch made in the app isn't connected to an online one until its first push
    const args = track.configured ? ['push'] : ['push', '--set-upstream', track.remote!, 'HEAD'];
    const r = await runGit(root, args, {
      timeoutMs: TRANSFER_TIMEOUT_MS,
      env: options.background ? await quietEnv(root) : {},
    });
    if (r.code === 0) return { status: /Everything up-to-date/i.test(r.stderr) ? 'upToDate' : 'pushed' };
    if (/\((non-fast-forward|fetch first)\)/i.test(r.stderr)) {
      return fail('The online copy has changes you do not have yet. Pull first, then push again.', r.stderr);
    }
    return remoteFailure(r, root, 'Git push');
  }));
}

/** Add a commit that reverses `sha`, or change nothing and explain why. */
export function revertCommit(projectPath: string, sha: string): Promise<void> {
  return withRepo(projectPath, async () => {
    await assertNoMerge(projectPath);
    const repo = await openRepo(projectPath);
    const busy = busyFailure(repo);
    if (busy) throw new Error(busy.message);
    const r = await runGit(repo.root, ['revert', '--no-edit', sha]);
    if (r.code === 0) return;
    const conflicted = (await unmergedStages(repo.root)).size > 0;
    if (existsSync(join(repo.gitDir, 'REVERT_HEAD'))) {
      const abort = await runGit(repo.root, ['revert', '--abort']);
      if (abort.code !== 0) throw new Error(gitErrorMessage(abort, repo.root, 'Git revert --abort'));
    }
    if (conflicted) throw new Error('Later versions changed the same text, so this change cannot be reversed automatically. Nothing was changed.');
    if (/is a merge but no -m option/i.test(r.stderr)) {
      throw new Error('This version combined your changes with someone else\'s, so it cannot be reversed here.');
    }
    if (/would be overwritten/i.test(r.stderr)) {
      throw new Error('You have changes that are not committed yet in the same files. Commit them first, then revert.');
    }
    throw new Error(gitErrorMessage(r, repo.root, 'Git revert'));
  });
}
