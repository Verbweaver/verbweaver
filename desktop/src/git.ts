/** Running git and reading its results, for the main process. */
import { spawn } from 'child_process';

export interface GitResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
  /** Set when git could not be started at all (e.g. ENOENT: not installed) */
  spawnError?: NodeJS.ErrnoException;
  /** Set when git was stopped because it took longer than `timeoutMs` */
  timedOut?: boolean;
}

export interface RunGitOptions {
  env?: NodeJS.ProcessEnv;
  /** Stop git and return `timedOut` after this long. Default: no limit. */
  timeoutMs?: number;
  /** Text to send to git's standard input */
  input?: string;
}

/**
 * Run git in `cwd` and collect its output. Never rejects; check `code` / `spawnError`.
 * Messages are always in English, because callers match on them, and git never waits for input
 * in a terminal the user can't see.
 */
export function runGit(cwd: string, args: string[], options: RunGitOptions = {}): Promise<GitResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let stderr = '';
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const done = (r: Omit<GitResult, 'stdout' | 'stderr'>) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ ...r, stdout: Buffer.concat(chunks), stderr });
    };
    const git = spawn('git', args, {
      cwd,
      shell: false,
      env: { ...process.env, LC_ALL: 'C', LANGUAGE: '', GIT_TERMINAL_PROMPT: '0', ...options.env },
    });
    if (options.input !== undefined) {
      git.stdin.on('error', () => { /* git stopped early; its exit code says why */ });
      git.stdin.end(options.input);
    }
    git.stdout.on('data', (d: Buffer) => chunks.push(Buffer.from(d)));
    git.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
    git.on('error', (err: NodeJS.ErrnoException) => done({ code: null, spawnError: err }));
    git.on('close', (code: number | null) => done({ code }));
    if (options.timeoutMs) {
      timer = setTimeout(() => {
        git.kill();
        done({ code: null, timedOut: true });
      }, options.timeoutMs);
    }
  });
}

/** A readable message for a failed git command, shown to the user on the Version Control page. */
export function gitErrorMessage(r: GitResult, cwd: string, what: string): string {
  if (r.spawnError) {
    return r.spawnError.code === 'ENOENT'
      ? 'Git is not installed, or Verbweaver cannot find it. Install Git and restart Verbweaver.'
      : `Could not run Git: ${r.spawnError.message}`;
  }
  if (/dubious ownership/i.test(r.stderr)) {
    return 'Git refused to open this folder because it belongs to a different user account. ' +
      'To trust it, run this in a terminal, then click refresh:\n\n' +
      `git config --global --add safe.directory "${cwd}"`;
  }
  return r.stderr.trim() || `${what} failed (git exit code ${r.code})`;
}

export function isNotARepo(r: GitResult): boolean {
  return r.code === 128 && /not a git repository/i.test(r.stderr);
}

/**
 * Whether `dir` is inside a Git working tree, and the project's path relative to the repo root
 * (`prefix`, e.g. "novel/"; empty when the project is the repo root). A project can live in a
 * subfolder of an existing repo, such as a clone from GitHub.
 */
export async function gitRepoInfo(dir: string): Promise<{ inRepo: boolean; prefix: string; result: GitResult }> {
  const r = await runGit(dir, ['rev-parse', '--is-inside-work-tree', '--show-prefix']);
  if (r.code !== 0) return { inRepo: false, prefix: '', result: r };
  const [inside, prefix = ''] = r.stdout.toString('utf8').split('\n');
  return { inRepo: inside.trim() === 'true', prefix: prefix.trim(), result: r };
}

/**
 * Run a git command on a list of files. The names go through standard input, because a long list
 * doesn't fit on a Windows command line, and are matched literally, so "Part [1].md" is only that
 * file (#247). Works with the commands that take --pathspec-from-file, such as add and commit.
 */
export function runGitOnFiles(cwd: string, args: string[], files: string[]): Promise<GitResult> {
  return runGit(cwd, ['--literal-pathspecs', ...args, '--pathspec-from-file=-', '--pathspec-file-nul'], {
    input: files.join('\0'),
  });
}
