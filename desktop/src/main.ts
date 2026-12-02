import { 
  app, 
  BrowserWindow, 
  Menu, 
  shell, 
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  dialog,
  protocol
} from 'electron';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import { spawn, ChildProcess, execFile, execSync } from 'child_process';
import { autoUpdater } from 'electron-updater';
import { RELEASES_URL, type UpdateCheckOutcome, type DependencyStatus } from '@verbweaver/shared';
import Store from 'electron-store';
import * as net from 'net';
import * as path from 'path';
import * as fs from 'fs/promises';
import matter from 'gray-matter';
import * as jsYaml from 'js-yaml';
import { ProjectWatcher } from './projectWatcher';
// For Windows Job Objects, we'll lazy-load ffi bindings only on win32

// Helper function to generate a slug for filenames (simple version)
function slugify(text: string): string {
  if (!text) return 'untitled';
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-') // Replace spaces with -
    .replace(/[^\w-]+/g, '') // Remove all non-word chars
    .replace(/--+/g, '-'); // Replace multiple - with single -
}

// Inverse-ish of slugify for display: "my-node-name" -> "My Node Name"
function deslugify(stem: string): string {
  return stem
    .split('-')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

// gray-matter options using a YAML 1.2-like schema (avoids boolean-ish coercion and needless quoting)
const yamlMatterOptions = {
  engines: {
    yaml: {
      parse: (src: string) => jsYaml.load(src, { schema: jsYaml.JSON_SCHEMA }) as any,
      stringify: (data: any) => jsYaml.dump(data, { schema: jsYaml.JSON_SCHEMA, indent: 2, lineWidth: -1 })
    }
  }
};

// If a front-matter title was auto-derived from the old file name, re-derive it from the new one.
// Custom titles (that don't slugify to the old name) are left alone. Returns true if the file changed.
async function retitleAfterRename(mdFilePath: string, oldName: string, newName: string): Promise<boolean> {
  if (!existsSync(mdFilePath)) return false;
  const parsed = matter(await fs.readFile(mdFilePath, 'utf8'), yamlMatterOptions as any);
  const fm = (parsed.data || {}) as Record<string, any>;
  if (typeof fm.title !== 'string' || !fm.title) return false;
  if (slugify(fm.title) !== slugify(oldName)) return false;
  const newTitle = deslugify(newName);
  if (newTitle === fm.title) return false;
  const updated = { ...fm, title: newTitle, modified: new Date().toISOString() };
  await fs.writeFile(mdFilePath, matter.stringify(parsed.content || '', updated, yamlMatterOptions as any), 'utf8');
  return true;
}

// Map a path-style link target from an old node path to a new one. oldRel/newRel are relative to nodes/.
// Link targets may be written relative to nodes/ ("a/b.md"), relative to the project ("nodes/a/b.md"),
// or (files only) as a bare basename ("b.md"); ".md" is optional and its presence is preserved.
// For directory moves, targets under the directory are prefix-remapped. Returns null if unaffected.
function remapLinkTarget(target: string, oldRel: string, newRel: string, isDir: boolean, allowBasename: boolean): string | null {
  const t = target.replace(/\\/g, '/');
  const pairs: Array<[string, string]> = [[oldRel, newRel], [`nodes/${oldRel}`, `nodes/${newRel}`]];
  if (isDir) {
    for (const [o, n] of pairs) {
      if (t === o) return n;
      if (t.startsWith(o + '/')) return n + t.slice(o.length);
    }
    return null;
  }
  const oldBase = oldRel.split('/').pop() || oldRel;
  const newBase = newRel.split('/').pop() || newRel;
  if (allowBasename && oldBase !== newBase) pairs.push([oldBase, newBase]);
  const stripMd = (s: string) => s.replace(/\.md$/i, '');
  for (const [o, n] of pairs) {
    if (t === o) return n;
    if (t === stripMd(o)) return stripMd(n);
  }
  return null;
}

// Rewrite front-matter `links` and body [[wikilinks]] in every node that points at a moved path.
// Call after the move. Returns the number of files updated.
async function rewriteInboundLinks(nodesDir: string, oldRel: string, newRel: string, isDir: boolean): Promise<number> {
  if (!existsSync(nodesDir)) return 0;
  const mdFiles: string[] = [];
  const walk = async (dir: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.endsWith('.md')) mdFiles.push(full);
    }
  };
  await walk(nodesDir);

  // Bare-basename front-matter links resolve only when the basename is unique (see nodeStore
  // resolveLinksToIds), so only remap them if no other node still has the old basename.
  // Wikilinks always resolve relative to nodes/ (graph:loadData), so never basename-match those.
  const oldBaseLower = (oldRel.split('/').pop() || oldRel).toLowerCase();
  const allowBasename = !isDir && !mdFiles.some(f => path.basename(f).toLowerCase() === oldBaseLower);

  let updatedFiles = 0;
  for (const full of mdFiles) {
    try {
      const parsed = matter(await fs.readFile(full, 'utf8'), yamlMatterOptions as any);
      const fm = (parsed.data || {}) as Record<string, any>;
      let changed = false;

      let newLinks = fm.links;
      if (Array.isArray(fm.links)) {
        newLinks = fm.links.map((l: any) => {
          if (typeof l !== 'string') return l;
          const mapped = remapLinkTarget(l, oldRel, newRel, isDir, allowBasename);
          if (mapped !== null && mapped !== l) { changed = true; return mapped; }
          return l;
        });
      }

      const newBody = (parsed.content || '').replace(/\[\[([^\]]+)\]\]/g, (whole: string, inner: string) => {
        const mapped = remapLinkTarget(inner, oldRel, newRel, isDir, false);
        if (mapped !== null && mapped !== inner) { changed = true; return `[[${mapped}]]`; }
        return whole;
      });

      if (changed) {
        const fmOut = Array.isArray(fm.links) ? { ...fm, links: newLinks } : fm;
        await fs.writeFile(full, matter.stringify(newBody, fmOut, yamlMatterOptions as any), 'utf8');
        updatedFiles++;
      }
    } catch (e) {
      console.warn(`[fs:moveFile] Failed to update links in ${full}:`, e);
    }
  }
  return updatedFiles;
}

// Download page for a PDF engine that matches the instructions shown for this OS (#137)
function pdfEngineInstallUrl(): string {
  if (process.platform === 'darwin') return 'https://www.tug.org/mactex/';
  if (process.platform === 'linux') return 'https://www.tug.org/texlive/';
  return 'https://miktex.org/download/';
}

// Define DocFile interface
interface DocFile {
  name: string;
  path: string;
  type: 'file' | 'directory';
  title?: string; // first H1 of a Markdown doc, else the file name
  children?: DocFile[];
}

// Returns the text of the first level-1 ATX heading ("# Title"), ignoring a leading
// YAML front-matter block and fenced code blocks. Falls back to `fallback`.
function extractDocTitle(content: string, fallback: string): string {
  const lines = content.split(/\r?\n/);
  let i = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, idx) => idx > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) i = end + 1;
  }
  let fence: string | null = null;
  for (; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const h1 = line.match(/^\s{0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/);
    if (h1 && h1[1].trim()) return h1[1].trim();
  }
  return fallback;
}

// Variant blocks in a guide (#137): lines between "<!-- only: desktop -->" (or "web") and
// "<!-- /only -->" show only in that variant. Markers inside code fences are left alone, an
// unclosed block runs to the end. Mirrors _filter_doc_for_variant in backend docs.py.
const ONLY_OPEN_RE = /^\s{0,3}<!--\s*only:\s*(desktop|web)\s*-->\s*$/i;
const ONLY_CLOSE_RE = /^\s{0,3}<!--\s*\/only\s*-->\s*$/i;
function filterDocForVariant(content: string, variant: 'desktop' | 'web'): string {
  const out: string[] = [];
  let fence: string | null = null;
  let block: string | null = null;
  for (const line of content.split(/(?<=\n)/)) {
    const bare = line.replace(/\r?\n$/, '');
    if (fence === null && block === null) {
      const m = bare.match(ONLY_OPEN_RE);
      if (m) { block = m[1].toLowerCase(); continue; }
    } else if (fence === null && block !== null && ONLY_CLOSE_RE.test(bare)) {
      block = null;
      continue;
    }
    const fenceMatch = bare.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
    }
    if (block === null || block === variant) out.push(line);
  }
  return out.join('');
}

// Help list order: README first (default page), the rest by title, case-insensitive.
function compareDocsForHelp(a: DocFile, b: DocFile): number {
  const aReadme = a.name.toLowerCase() === 'readme.md';
  const bReadme = b.name.toLowerCase() === 'readme.md';
  if (aReadme !== bReadme) return aReadme ? -1 : 1;
  return (a.title ?? a.name).localeCompare(b.title ?? b.name, undefined, { sensitivity: 'base' });
}

// Docs that don't apply to the desktop app, from docs/help-docs.json ("hiddenOn": {"desktop": [...]}).
// A missing or unreadable manifest hides nothing.
async function loadDocsHiddenOnDesktop(docsPath: string): Promise<Set<string>> {
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(docsPath, 'help-docs.json'), 'utf-8'));
    const hidden = manifest?.hiddenOn?.desktop;
    return new Set(Array.isArray(hidden) ? hidden.map((n: unknown) => String(n).toLowerCase()) : []);
  } catch (error) {
    console.warn('Could not read docs/help-docs.json; showing all docs:', error);
    return new Set();
  }
}

// Initialize electron store with encryption
const store = new Store({
  encryptionKey: process.env.ELECTRON_STORE_ENCRYPTION_KEY || 'verbweaver-secret-key'
});

// Watches the open project for outside changes and tells the renderer (issue #172)
const projectWatcher = new ProjectWatcher((change) => {
  mainWindow?.webContents.send('file:changed', change);
});

/** Make `projectPath` the current project for the main process and watch it. */
function setCurrentProject(projectPath: string): void {
  store.set('currentProjectPath', projectPath);
  projectWatcher.start(projectPath);
}

let mainWindow: BrowserWindow | null = null;
let backendProcess: ChildProcess | null = null;
let backendPort: number | null = null;
// Track uvicorn child pid if printed ("Started server process [PID]") so we can kill it explicitly
let backendServerPid: number | null = null;
// Windows Job object handle to ensure backend and its children die together
// Note: previous Job-object approach removed due to build issues

// Configuration
const isDevelopment = process.env.NODE_ENV === 'development';
// Resolve templates defaults root (repo assets in dev, packaged in prod)
async function resolveTemplatesDefaultsRoot(): Promise<string | null> {
  const devAssets = join(__dirname, '../../../assets/templates');
  const packagedDefaults = join(process.resourcesPath, 'templates-defaults');
  const exists = async (p: string) => { try { await fs.stat(p); return true } catch { return false } };
  if (isDevelopment && await exists(devAssets)) return devAssets;
  if (await exists(packagedDefaults)) return packagedDefaults;
  return null;
}

async function copyTree(src: string, dst: string) {
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const e of entries) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) {
      await fs.mkdir(d, { recursive: true });
      await copyTree(s, d);
    } else {
      await fs.mkdir(path.dirname(d), { recursive: true });
      await fs.copyFile(s, d);
    }
  }
}

// Project README template: the user's global copy (the one Settings → Templates edits),
// then older global layouts, then the packaged/dev defaults (assets/templates/projects).
async function findProjectReadmeTemplate(globalBase: string, defaultsRoot: string | null): Promise<string | null> {
  const candidates = [
    join(globalBase, 'project', 'README.md'),
    join(globalBase, 'templates', 'project', 'README.md'),
    join(globalBase, 'templates', 'projects', 'README.md'),
    join(globalBase, 'projects', 'README.md'),
  ];
  if (defaultsRoot) candidates.push(join(defaultsRoot, 'projects', 'README.md'));
  for (const c of candidates) {
    try {
      if ((await fs.stat(c)).isFile()) return c;
    } catch {}
  }
  return null;
}

function renderProjectReadme(raw: string, name: string, description?: string): string {
  return raw
    .replace(/\{\{\s*PROJECT_NAME\s*\}\}/g, () => name)
    .replace(/\{\{\s*PROJECT_DESCRIPTION\s*\}\}/g, () => (description || '').trim());
}

// Write README.md into a project from the template. Keeps an existing README unless overwrite is set.
async function writeProjectReadme(
  projectPath: string,
  name: string,
  description: string | undefined,
  globalBase: string,
  overwrite: boolean,
): Promise<boolean> {
  const dst = join(projectPath, 'README.md');
  if (!overwrite) {
    try { await fs.stat(dst); return false } catch {}
  }
  const src = await findProjectReadmeTemplate(globalBase, await resolveTemplatesDefaultsRoot());
  if (!src) return false;
  const raw = await fs.readFile(src, 'utf-8');
  await fs.writeFile(dst, renderProjectReadme(raw, name, description), 'utf-8');
  return true;
}

const BACKEND_STARTUP_TIMEOUT = 60000; // 60 seconds
const REPORT_ISSUE_URL = 'https://github.com/Verbweaver/verbweaver/issues';

const DEV_RENDERER_ORIGIN = 'http://localhost:3000';

// True only for the app's own renderer: the Vite dev server in development, the bundled
// renderer/index.html when packaged. Every page loaded in the main window gets the preload's
// window.electronAPI, so nothing else may be loaded there or call IPC.
function isAppUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (isDevelopment) return parsed.origin === DEV_RENDERER_ORIGIN;
    if (parsed.protocol !== 'file:') return false;
    const rendererIndex = pathToFileURL(join(process.resourcesPath, 'renderer', 'index.html'));
    // Compare decoded paths (Chromium and Node may percent-encode differently, e.g. spaces or
    // non-ASCII user names); Windows paths are case-insensitive.
    const norm = (p: string) => {
      const decoded = decodeURIComponent(p);
      return process.platform === 'win32' ? decoded.toLowerCase() : decoded;
    };
    return norm(parsed.pathname) === norm(rendererIndex.pathname);
  } catch {
    return false;
  }
}

function assertTrustedSender(event: IpcMainEvent | IpcMainInvokeEvent, channel: string): boolean {
  const frame = event.senderFrame;
  if (frame && frame.parent === null && isAppUrl(frame.url)) return true;
  console.warn(`Rejected IPC "${channel}" from untrusted sender: ${frame?.url ?? '<destroyed frame>'}`);
  return false;
}

// ipcMain wrappers that drop messages from anything other than the app's main frame.
const ipc = {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => any) {
    ipcMain.handle(channel, (event, ...args) => {
      if (!assertTrustedSender(event, channel)) throw new Error('Untrusted IPC sender');
      return listener(event, ...args);
    });
  },
  on(channel: string, listener: (event: IpcMainEvent, ...args: any[]) => void) {
    ipcMain.on(channel, (event, ...args) => {
      if (assertTrustedSender(event, channel)) listener(event, ...args);
    });
  },
};

app.on('web-contents-created', (_, contents) => {
  contents.on('will-navigate', (event, navigationUrl) => {
    // Keep the window on the app. External http(s) links open in the system browser instead.
    if (isAppUrl(navigationUrl)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(navigationUrl)) {
      shell.openExternal(navigationUrl);
    }
  });

  contents.setWindowOpenHandler(({ url }) => {
    // Open external links in default browser
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
});

// Backend process management
async function findAvailablePort(startPort: number = 8000): Promise<number> {
  const isPortAvailable = (port: number): Promise<boolean> => {
    return new Promise((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.once('listening', () => {
        server.close();
        resolve(true);
      });
      server.listen(port);
    });
  };

  let port = startPort;
  while (!(await isPortAvailable(port)) && port < startPort + 100) {
    port++;
  }
  return port;
}

type DataLocations = { databaseUrl: string; gitProjectsRoot: string };

// Data Locations the running backend was started with (null until it starts)
let activeDataLocations: DataLocations | null = null;

// Database URL and Git projects root used when Settings -> Profile -> Data Locations are left empty
function getDataLocationDefaults(): DataLocations {
  const userDataDir = app.getPath('userData');
  return {
    databaseUrl: process.env.DATABASE_URL || `sqlite+aiosqlite:///${join(userDataDir, 'verbweaver.db')}`,
    gitProjectsRoot: process.env.GIT_PROJECTS_ROOT || join(userDataDir, 'git-repos'),
  };
}

async function startBackend(): Promise<{ port: number; pid: number }> {
  if (backendProcess) {
    console.log('Backend already running');
    return { port: backendPort!, pid: backendProcess.pid! };
  }

  const port = await findAvailablePort();
  
  // Resolve backend base path
  let backendPath: string;
  if (isDevelopment) {
    // In development, go from dist/main up to project root, then to backend
    backendPath = join(__dirname, '../../../backend');
  } else {
    backendPath = join(process.resourcesPath, 'backend');
  }
  
  console.log('Backend path:', backendPath);
  
  // Check if backend exists
  if (!existsSync(backendPath)) {
    throw new Error(`Backend directory not found at: ${backendPath}`);
  }
  
  // When packaged, prefer spawning the bundled backend binary; in dev, use Python + uvicorn
  const useBundledBinary = !isDevelopment;
  
  return new Promise((resolve, reject) => {
    // Resolve configurable storage locations
    const userDataDir = app.getPath('userData');
    const preferences = (store.get('preferences', {}) as any) || {};
    const dataDefaults = getDataLocationDefaults();
    const defaultGlobalTemplates = join(userDataDir, 'templates');
    const dbUrl = (preferences.databaseUrl as string) || dataDefaults.databaseUrl;
    const gitRoot = (preferences.gitProjectsRoot as string) || dataDefaults.gitProjectsRoot;
    activeDataLocations = { databaseUrl: dbUrl, gitProjectsRoot: gitRoot };
    const globalTemplatesDir = (store.get('globalTemplatesDir') as string) || process.env.GLOBAL_TEMPLATES_DIR || defaultGlobalTemplates;

    // Sanitize environment for backend: Electron/Node often set DEBUG=electron*, which breaks Pydantic bool parsing
    const envBase: NodeJS.ProcessEnv = { ...buildAugmentedEnvForSpawns() };
    delete envBase.DEBUG;

    if (useBundledBinary) {
      const platformDir = process.platform === 'win32' ? 'win' : (process.platform === 'darwin' ? 'mac' : 'linux');
      const exeName = process.platform === 'win32' ? 'verbweaver-backend.exe' : 'verbweaver-backend';
      const binaryPath = join(backendPath, platformDir, exeName);

      if (!existsSync(binaryPath)) {
        throw new Error(`Bundled backend binary not found at ${binaryPath}`);
      }

      // Spawn bundled backend directly (no shell) so we track the real PID and can terminate it reliably
      backendProcess = spawn(binaryPath, [], {
        env: {
          ...envBase,
          PORT: port.toString(),
          DATABASE_URL: dbUrl,
          GIT_PROJECTS_ROOT: gitRoot,
          GLOBAL_TEMPLATES_DIR: globalTemplatesDir,
          SECRET_KEY: store.get('secretKey', 'default-secret-key-change-in-production') as string,
          BACKEND_CORS_ORIGINS: JSON.stringify([
            'http://localhost:3000',
            'http://localhost:3001',
            `http://localhost:${port}`,
            `http://127.0.0.1:${port}`,
            'file://'
          ])
        },
        shell: false,
        windowsHide: true,
        detached: false
      });
    } else {
      // Development: try to use a local Python + uvicorn
      // Try to use virtual environment first, then fall back to system Python
      let pythonExecutable: string | null = null;
      // Venv may live at the repo root (setup-backend.ps1 / build-and-run.sh) or in backend/ (README),
      // with a Windows (Scripts/python.exe) or POSIX (bin/python) layout.
      const venvPythonCandidates = [
        join(backendPath, '..', '.venv', 'Scripts', 'python.exe'),
        join(backendPath, '..', '.venv', 'bin', 'python'),
        join(backendPath, '.venv', 'Scripts', 'python.exe'),
        join(backendPath, '.venv', 'bin', 'python'),
      ];
      const venvPythonPath = venvPythonCandidates.find((p) => existsSync(p));
      if (venvPythonPath) {
        pythonExecutable = venvPythonPath;
        console.log('Using virtual environment Python:', pythonExecutable);
      } else {
        const pythonCommands = process.platform === 'win32' ? ['py', 'python', 'python3'] : ['python3', 'python'];
        for (const cmd of pythonCommands) {
          try {
            execSync(`${cmd} --version`, { stdio: 'ignore' });
            pythonExecutable = cmd;
            console.log(`Found Python executable: ${cmd}`);
            break;
          } catch {}
        }
      }
      if (!pythonExecutable) {
        throw new Error('Python not found. Please ensure Python is installed and in your PATH, or run the setup script to create a virtual environment.');
      }

      backendProcess = spawn(pythonExecutable, [
        '-m', 'uvicorn',
        'app.main:app',
        '--host', '127.0.0.1',
        '--port', port.toString(),
        '--no-access-log'
      ], {
        cwd: backendPath,
        env: {
          ...envBase,
          PYTHONUNBUFFERED: '1',
          DATABASE_URL: dbUrl,
          GIT_PROJECTS_ROOT: gitRoot,
          GLOBAL_TEMPLATES_DIR: globalTemplatesDir,
          SECRET_KEY: store.get('secretKey', 'default-secret-key-change-in-production') as string,
          BACKEND_CORS_ORIGINS: JSON.stringify([
            'http://localhost:3000',
            'http://localhost:3001',
            `http://localhost:${port}`,
            `http://127.0.0.1:${port}`,
            'file://'
          ])
        },
        shell: process.platform === 'win32'
      });
    }

    const currentProcess = backendProcess;

    // Settle start-up once: ready, spawn error, early exit, or timeout
    let settled = false;
    const recentStderr: string[] = [];
    const succeed = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      backendPort = port;
      resolve({ port, pid: currentProcess.pid! });
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(error);
    };
    const timeout = setTimeout(() => {
      fail(new Error(`Backend did not start within ${BACKEND_STARTUP_TIMEOUT / 1000} seconds`));
      // Don't leave a half-started backend running
      stopBackend().catch(() => {});
    }, BACKEND_STARTUP_TIMEOUT);

    currentProcess.stdout?.on('data', (data) => {
      console.log(`Backend: ${data}`);
      mainWindow?.webContents.send('backend:log', data.toString());
      try {
        const m = /Started server process \[(\d+)\]/.exec(String(data));
        if (m && m[1]) backendServerPid = parseInt(m[1], 10);
      } catch {}
      
      if (data.toString().includes('Uvicorn running on')) {
        // Add a small delay to ensure the server is fully started
        setTimeout(succeed, 1000);
      }
    });

    currentProcess.stderr?.on('data', (data) => {
      console.error(`Backend Error: ${data}`);
      mainWindow?.webContents.send('backend:log', `ERROR: ${data}`);
      // Keep the last few stderr lines to explain an early exit
      recentStderr.push(...String(data).split(/\r?\n/).filter((line) => line.trim()));
      if (recentStderr.length > 20) recentStderr.splice(0, recentStderr.length - 20);
      try {
        const m = /Started server process \[(\d+)\]/.exec(String(data));
        if (m && m[1]) backendServerPid = parseInt(m[1], 10);
      } catch {}
      
      // Also check stderr for the startup message
      if (data.toString().includes('Uvicorn running on')) {
        // Add a small delay to ensure the server is fully started
        setTimeout(succeed, 1000);
      }
    });

    currentProcess.on('error', (error) => {
      fail(error);
    });

    currentProcess.on('exit', (code) => {
      console.log(`Backend process exited with code ${code}`);
      backendProcess = null;
      backendPort = null;
      backendServerPid = null;
    });

    // 'close' fires after stdio is flushed, so the stderr tail is complete
    currentProcess.on('close', (code, signal) => {
      const how = code !== null ? `code ${code}` : `signal ${signal}`;
      const tail = recentStderr.length ? `\n${recentStderr.join('\n')}` : '';
      fail(new Error(`Backend exited with ${how} before it was ready.${tail}`));
    });
  });
}

// Windows Job helpers were removed due to packaging issues; using taskkill strategy instead

async function stopBackend(): Promise<void> {
  if (!backendProcess) {
    return;
  }
  
  const processToKill = backendProcess;
  
  return new Promise((resolve) => {
    processToKill.on('exit', () => {
      backendProcess = null;
      backendPort = null;
      backendServerPid = null;
      resolve();
    });
    
    try {
      if (process.platform === 'win32' && processToKill.pid) {
        // Ensure entire tree is terminated by PID and image name
        const killerTree = spawn('taskkill', ['/pid', processToKill.pid.toString(), '/f', '/t']);
        killerTree.on('error', () => { try { processToKill.kill(); } catch {} });
        const killerImage = spawn('taskkill', ['/im', 'verbweaver-backend.exe', '/f']);
        killerImage.on('error', () => {});
        // If we discovered the uvicorn child pid, kill that explicitly as well
        if (backendServerPid) {
          try { spawn('taskkill', ['/pid', String(backendServerPid), '/f']); } catch {}
        }
        // Enumerate any remaining processes by name/command line and kill them
        killAllBackendsWindows().finally(() => {});
      } else {
        try { processToKill.kill('SIGTERM'); } catch {}
        // As a safety, force kill after short grace period if still alive
        setTimeout(() => { try { processToKill.kill('SIGKILL'); } catch {} }, 3000);
      }
    } catch (error) {
      console.error('Error stopping backend:', error);
      resolve();
    }
  });
}

function createWindow() {
  // Create the browser window with security options
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false
    },
    // Packaged builds ship icon.png via extraResources; app.asar only contains dist/
    icon: isDevelopment
      ? join(__dirname, '../../resources/icon.png')
      : join(process.resourcesPath, 'icon.png'),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    frame: process.platform !== 'darwin',
    show: true // Show window immediately; still show again on ready-to-show
  });

  // Show window when ready
  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // Extra visibility/logging for troubleshooting renderer load
  mainWindow.webContents.on('did-finish-load', () => {
    try { mainWindow?.show(); } catch {}
  });
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error('Renderer failed to load:', { errorCode, errorDescription, validatedURL });
    try { mainWindow?.show(); } catch {}
  });

  // Load the frontend
  if (isDevelopment) {
    mainWindow.loadURL('http://localhost:3000');
    mainWindow.webContents.openDevTools();
  } else {
    // Load the prebuilt frontend from extraResources (renderer)
    const rendererIndex = join(process.resourcesPath, 'renderer', 'index.html');
    mainWindow.loadFile(rendererIndex);
  }

  // Auto-open most recent project if available
  const recentProjects = store.get('recentProjects', []) as string[];
  if (recentProjects.length > 0) {
    const mostRecentProject = recentProjects[0];
    if (existsSync(mostRecentProject)) {
      console.log('Auto-opening most recent project:', mostRecentProject);
      // Set the project path in the store
      setCurrentProject(mostRecentProject);
      // Notify the renderer after a short delay to ensure it's loaded
      setTimeout(() => {
        mainWindow?.webContents.send('project:opened', mostRecentProject);
      }, 2000);
    }
  }

  // Handle external links
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Handle window closed
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Create app menu
function createMenu() {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        {
          label: 'New Project',
          accelerator: 'CmdOrCtrl+N',
          click: () => {
            console.log('New Project menu clicked - sending to renderer');
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('menu-new-project');
            } else {
              console.error('Main window is not available');
            }
          }
        },
        {
          label: 'Open Project',
          accelerator: 'CmdOrCtrl+O',
          click: () => {
            console.log('Open Project menu clicked - sending to renderer');
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('menu-open-project');
            } else {
              console.error('Main window is not available');
            }
          }
        },
        { type: 'separator' },
        {
          label: 'Settings',
          accelerator: 'CmdOrCtrl+,',
          click: () => {
            console.log('Settings menu clicked - sending to renderer');
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('menu-settings');
            } else {
              console.error('Main window is not available');
            }
          }
        },
        { type: 'separator' },
        {
          label: 'Exit',
          accelerator: process.platform === 'darwin' ? 'Cmd+Q' : 'Ctrl+Q',
          click: () => {
            app.quit();
          }
        }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        // Without this item macOS gives text fields no Cmd+A (#182)
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Check for Updates…',
          click: async () => {
            await showUpdateOutcome(await checkForUpdatesShared());
          }
        },
        {
          label: 'Documentation',
          click: () => {
            mainWindow?.webContents.send('menu-help-documentation');
          }
        },
        {
          label: 'Report Issue',
          click: () => {
            shell.openExternal(REPORT_ISSUE_URL);
          }
        },
        { type: 'separator' },
        {
          label: 'About',
          click: () => {
            dialog.showMessageBox(mainWindow!, {
              type: 'info',
              title: 'About Verbweaver',
              message: 'Verbweaver Desktop',
              detail: `Version: ${app.getVersion()}\nElectron: ${process.versions.electron}\nNode: ${process.versions.node}`,
              buttons: ['OK']
            });
          }
        }
      ]
    }
  ];

  if (process.platform === 'darwin') {
    template.unshift({
      label: app.getName(),
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services', submenu: [] },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    });
  }

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

// ---- Updates ----
// The Help menu and the Support page (IPC 'update:check') share this check. When an update is
// available it downloads in the background, and setupAutoUpdater() prompts for a restart.

function releaseNotesText(notes: unknown): string {
  const raw = Array.isArray(notes)
    ? notes.map((n: any) => (typeof n === 'string' ? n : n?.note || '')).join('\n\n')
    : typeof notes === 'string' ? notes : '';
  // The GitHub provider returns HTML, but message boxes show plain text.
  return raw
    .replace(/<br\s*\/?>|<\/(p|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function checkForUpdatesShared(): Promise<UpdateCheckOutcome> {
  const current = app.getVersion();
  try {
    autoUpdater.autoDownload = true;
    const result = await autoUpdater.checkForUpdates();
    // null: electron-updater skips the check in builds that aren't installed (dev / unpacked).
    if (!result) return { status: 'unsupported', version: current };
    if (result.isUpdateAvailable) {
      return {
        status: 'available',
        version: result.updateInfo.version,
        notes: releaseNotesText(result.updateInfo.releaseNotes),
      };
    }
    return { status: 'current', version: current };
  } catch (e) {
    const detail = String(e);
    console.error('Update check failed:', e);
    // 404 / "Cannot find latest*.yml": the release is missing its update metadata (#17).
    const missingMetadata = /Cannot find latest|HttpError: 404/i.test(detail);
    const message = missingMetadata
      ? "Update information for the latest release wasn't found. " +
        'You can download the newest version from the Releases page.'
      : "Couldn't check for updates. Check your internet connection, " +
        'or download the newest version from the Releases page.';
    return { status: 'error', message, detail };
  }
}

function showAppMessageBox(options: Electron.MessageBoxOptions) {
  return mainWindow ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options);
}

// Explain a failed backend start. Packaged builds run a bundled helper, not Python (#119).
async function showBackendStartupError(error: unknown): Promise<void> {
  let details = error instanceof Error ? error.message : String(error);
  if (details.length > 1500) details = `…${details.slice(-1500)}`;

  if (isDevelopment) {
    dialog.showErrorBox('Backend Error',
      'Failed to start the backend server (development mode).\n\n' +
      'Check that the backend virtual environment exists (.venv) or that Python is on your PATH, ' +
      'or start the backend yourself and launch with SKIP_BACKEND=true.\n\n' +
      `Details: ${details}`
    );
    return;
  }

  const { response } = await showAppMessageBox({
    type: 'error',
    title: 'Verbweaver',
    message: "Verbweaver couldn't start its background helper.",
    detail:
      'Security software sometimes blocks it. Allow Verbweaver in your antivirus, then restart the app.\n\n' +
      "If that doesn't help, reinstall Verbweaver. If it still fails, choose Report Issue and " +
      'include the details below.\n\n' +
      `Details: ${details}`,
    buttons: ['Report Issue', 'Close'],
    defaultId: 1,
    cancelId: 1,
  });
  if (response === 0) {
    await shell.openExternal(REPORT_ISSUE_URL);
  }
}

async function showUpdateOutcome(outcome: UpdateCheckOutcome): Promise<void> {
  switch (outcome.status) {
    case 'available':
      await showAppMessageBox({
        type: 'info',
        title: `Update available: ${outcome.version}`,
        message: `Verbweaver ${outcome.version} is available. It will download in the background, and you'll be asked to restart when it's ready.`,
        detail: outcome.notes || 'See the release notes on the Releases page.',
        buttons: ['OK'],
      });
      return;
    case 'current':
      await showAppMessageBox({
        type: 'info',
        title: 'Up to date',
        message: `You are running the latest version (${outcome.version}).`,
        buttons: ['OK'],
      });
      return;
    case 'unsupported':
    case 'error': {
      const isError = outcome.status === 'error';
      const { response } = await showAppMessageBox({
        type: isError ? 'error' : 'info',
        title: isError ? 'Update check failed' : 'Updates unavailable',
        message: isError
          ? outcome.message
          : 'Automatic updates only work in installed builds of Verbweaver.',
        detail: isError ? outcome.detail : undefined,
        buttons: ['Open Releases Page', 'OK'],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) shell.openExternal(RELEASES_URL);
      return;
    }
  }
}

function setupAutoUpdater() {
  // Registered once, so both check entry points get the restart prompt.
  autoUpdater.on('update-downloaded', async (info) => {
    const { response } = await showAppMessageBox({
      type: 'info',
      title: 'Update Ready',
      message: `Verbweaver ${info.version} has been downloaded. Restart to apply it now?`,
      detail: 'If you choose Later, the update is installed when you quit Verbweaver.',
      buttons: ['Restart Now', 'Later'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });
  autoUpdater.on('error', (e) => console.error('Auto-updater error:', e));

  // Check once at startup in installed builds (#137). A new version downloads in the
  // background and the prompt above appears when it's ready. Failures (e.g. offline)
  // are only logged; Help → Check for Updates… reports them.
  if (app.isPackaged) {
    setTimeout(() => {
      checkForUpdatesShared()
        .then((r) => { if (r.status === 'error') console.warn('Startup update check failed:', r.detail); })
        .catch((e) => console.warn('Startup update check failed:', e));
    }, 10_000);
  }
}

// IPC Handlers with error handling
function setupIpcHandlers() {
  // Manual update check from renderer (Support page)
  ipc.handle('update:check', () => checkForUpdatesShared());
  // Electron 43+ opens dialogs in Downloads when no defaultPath is given, instead of the
  // OS-remembered folder. Remember the last folder ourselves (fallback: Documents).
  const dialogDefaultPath = (fileName?: string): string => {
    const last = store.get('lastDialogDir') as string | undefined;
    const dir = last && existsSync(last) ? last : app.getPath('documents');
    return fileName ? join(dir, path.basename(fileName)) : dir;
  };
  const rememberDialogDir = (selected?: string) => {
    if (selected) store.set('lastDialogDir', path.dirname(selected));
  };

  // File operations
  ipc.handle('dialog:openDirectory', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory', 'createDirectory'],
      title: 'Select Project Location',
      defaultPath: dialogDefaultPath()
    });
    if (!result.canceled) rememberDialogDir(result.filePaths[0]);
    return result;
  });

  ipc.handle('fs:readDirectory', async (_event, dirPath: string) => {
    try {
      const projectPath = store.get('currentProjectPath');
      console.log(`[main] fs:readDirectory called with dirPath: "${dirPath}", projectPath: "${projectPath}"`);
      
      // Allow absolute paths even if no project is open (for global templates folder)
      const fullPath = path.isAbsolute(dirPath)
        ? dirPath
        : (projectPath ? path.join(projectPath as string, dirPath) : dirPath);
      
      console.log(`[main] fs:readDirectory resolved fullPath: "${fullPath}"`);
      
      const items = await fs.readdir(fullPath, { withFileTypes: true });
      console.log(`[main] fs:readDirectory found ${items.length} items in "${fullPath}":`, items.map(i => i.name));
      
      const result = items
        .filter(item => item.name !== '.gitkeep') // Exclude .gitkeep files as they are not actual nodes
        .map(item => ({
          name: item.name,
          // Return relative path from the project root, or just the filename for absolute paths with no project
          path: path.isAbsolute(dirPath) 
            ? (projectPath ? path.relative(projectPath as string, path.join(dirPath, item.name)) : item.name)
            : path.join(dirPath, item.name),
          type: item.isDirectory() ? 'directory' : 'file'
        }));
      
      console.log(`[main] fs:readDirectory returning ${result.length} items:`, result.map(i => ({ name: i.name, path: i.path, type: i.type })));
      return result;
    } catch (error) {
      console.error('[main] fs:readDirectory failed:', error);
      throw error;
    }
  });

  // Size and modification time of project files, for the Compiler's "By Date Modified"
  // and "By File Size" sorts (#105). Paths are project-relative; a path outside the
  // project or a missing file gives null.
  ipc.handle('fs:statFiles', async (_event, paths: string[]) => {
    const projectPath = store.get('currentProjectPath') as string | undefined;
    if (!projectPath || !Array.isArray(paths)) return [];
    const root = path.resolve(projectPath);
    return Promise.all(paths.map(async (p) => {
      try {
        const full = path.resolve(root, String(p));
        if (full !== root && !full.startsWith(root + path.sep)) return null;
        const st = await fs.stat(full);
        if (!st.isFile()) return null;
        return { path: p, size: st.size, mtimeMs: st.mtimeMs };
      } catch {
        return null;
      }
    }));
  });

  ipc.handle('dialog:saveFile', async (_, content: string) => {
    const result = await dialog.showSaveDialog(mainWindow!, {
      defaultPath: dialogDefaultPath(),
      filters: [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    
    if (!result.canceled && result.filePath) {
      await writeFile(result.filePath, content, 'utf-8');
      rememberDialogDir(result.filePath);
    }
    
    return result;
  });

  ipc.handle('dialog:saveJson', async (_event, defaultName: string, jsonText: string) => {
    const result = await dialog.showSaveDialog(mainWindow!, {
      defaultPath: dialogDefaultPath(defaultName || 'config.json'),
      filters: [
        { name: 'JSON', extensions: ['json'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    if (!result.canceled && result.filePath) {
      await writeFile(result.filePath, jsonText, 'utf-8');
      rememberDialogDir(result.filePath);
    }
    return result;
  });

  ipc.handle('dialog:saveBinary', async (_event, data: Uint8Array, defaultName?: string) => {
    const name = defaultName || 'export.bin'
    const lower = name.toLowerCase()
    const filters = lower.endsWith('.json')
      ? [
          { name: 'JSON', extensions: ['json'] },
          { name: 'All Files', extensions: ['*'] },
        ]
      : lower.endsWith('.png')
      ? [
          { name: 'PNG Image', extensions: ['png'] },
          { name: 'All Files', extensions: ['*'] },
        ]
      : [ { name: 'All Files', extensions: ['*'] } ]

    const result = await dialog.showSaveDialog(mainWindow!, {
      defaultPath: dialogDefaultPath(name),
      filters,
    });
    if (!result.canceled && result.filePath) {
      await fs.writeFile(result.filePath, Buffer.from(data));
      rememberDialogDir(result.filePath);
    }
    return result;
  });

  ipc.handle('fs:readFile', async (_, filePath: string) => {
    try {
      const projectPath = store.get('currentProjectPath');
      const fullPath = path.isAbsolute(filePath)
        ? filePath
        : (projectPath ? path.join(projectPath as string, filePath) : filePath);
      const content = await readFile(fullPath, 'utf-8');
      return content;
    } catch (error) {
      throw new Error(`Failed to read file: ${error}`);
    }
  });

  ipc.handle('fs:writeFile', async (_, filePath: string, content: string) => {
    try {
      // Allow absolute paths; if relative and a project exists, resolve relative to it
      const projectPath = store.get('currentProjectPath') as string | undefined
      const fullPath = path.isAbsolute(filePath) ? filePath : (projectPath ? path.join(projectPath, filePath) : filePath)
      // Ensure parent directory exists
      const dir = path.dirname(fullPath);
      
      if (!existsSync(dir)) {
        await mkdir(dir, { recursive: true });
      }
      // Write UTF-8 text content to a temp file, then rename it into place, so a concurrent
      // read never sees a truncated or half-written file (#112)
      const tmpPath = `${fullPath}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmpPath, content, 'utf8');
      try {
        await fs.rename(tmpPath, fullPath);
      } catch (renameError) {
        // Rename can fail on Windows when another process holds the file; fall back to writing in place
        await fs.unlink(tmpPath).catch(() => {});
        await writeFile(fullPath, content, 'utf8');
      }
    } catch (error) {
      console.error('[fs:writeFile] Failed', { filePath, error });
      throw new Error(`Failed to write file: ${error}`);
    }
  });

  ipc.handle('fs:deleteFile', async (_event, filePath: string) => {
    try {
      const projectPath = store.get('currentProjectPath');
      if (!projectPath) throw new Error('No project path set');
      
      const fullPath = path.isAbsolute(filePath) ? filePath : path.join(projectPath as string, filePath);
      await fs.unlink(fullPath);
    } catch (error) {
      console.error('Failed to delete file:', error);
      throw error;
    }
  });

  ipc.handle('fs:createDirectory', async (_event, dirPath: string) => {
    try {
      const projectPath = store.get('currentProjectPath') as string | undefined;
      const fullPath = path.isAbsolute(dirPath) ? dirPath : (projectPath ? path.join(projectPath, dirPath) : dirPath);
      await mkdir(fullPath, { recursive: true });
      return { success: true };
    } catch (error) {
      console.error('Failed to create directory:', error);
      throw error;
    }
  });

  // Bytes of a project file, e.g. for image thumbnails in the Editor (#178)
  ipc.handle('fs:readFileBinary', async (_event, filePath: string) => {
    const projectPath = store.get('currentProjectPath');
    const fullPath = path.isAbsolute(filePath)
      ? filePath
      : (projectPath ? path.join(projectPath as string, filePath) : filePath);
    const data = await fs.readFile(fullPath);
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  });

  ipc.handle('fs:writeFileBinary', async (_event, filePath: string, uint8Array: Uint8Array) => {
    try {
      const projectPath = store.get('currentProjectPath');
      if (!projectPath) throw new Error('No project path set');
      
      const fullPath = path.isAbsolute(filePath) ? filePath : path.join(projectPath as string, filePath);
      
      // Ensure directory exists
      const dir = path.dirname(fullPath);
      if (!existsSync(dir)) {
        await mkdir(dir, { recursive: true });
      }
      
      await fs.writeFile(fullPath, uint8Array);
      return { success: true };
    } catch (error) {
      console.error('Failed to write binary file:', error);
      throw error;
    }
  });

  ipc.handle('fs:moveFile', async (_event, oldPath: string, newPath: string) => {
    try {
      const projectPath = store.get('currentProjectPath');
      if (!projectPath) throw new Error('No project path set');
      
      const fullOldPath = path.isAbsolute(oldPath) ? oldPath : path.join(projectPath as string, oldPath);
      const fullNewPath = path.isAbsolute(newPath) ? newPath : path.join(projectPath as string, newPath);
      
      // Check if source exists
      if (!existsSync(fullOldPath)) {
        throw new Error(`Source path does not exist: ${oldPath}`);
      }
      
      // Check if destination already exists
      if (existsSync(fullNewPath)) {
        throw new Error(`Destination already exists: ${newPath}`);
      }
      
      // Ensure destination directory exists
      const destDir = path.dirname(fullNewPath);
      if (!existsSync(destDir)) {
        await mkdir(destDir, { recursive: true });
      }
      
      const isDir = (await fs.stat(fullOldPath)).isDirectory();
      const isMarkdown = !isDir && fullOldPath.toLowerCase().endsWith('.md');

      // Move the file/folder
      await fs.rename(fullOldPath, fullNewPath);

      // Non-Markdown files may have a <file>.metadata.md sidecar holding their node metadata; move it along.
      // (Directories carry their contents with them.)
      let sidecarPath: string | null = null;
      if (!isDir && !isMarkdown) {
        const oldMetadataPath = `${fullOldPath}.metadata.md`;
        const newMetadataPath = `${fullNewPath}.metadata.md`;
        if (existsSync(oldMetadataPath)) {
          try {
            if (existsSync(newMetadataPath)) throw new Error(`Destination sidecar already exists: ${newMetadataPath}`);
            await fs.rename(oldMetadataPath, newMetadataPath);
            sidecarPath = newMetadataPath;
          } catch (e) {
            console.warn('Failed to move metadata file:', e);
          }
        }
      }

      // Keep an auto-derived front-matter title in step with the file name (#39).
      let titleUpdated = false;
      if (!isDir) {
        try {
          const oldBase = path.basename(fullOldPath);
          const newBase = path.basename(fullNewPath);
          if (isMarkdown) {
            const oldStem = oldBase.replace(/\.md$/i, '');
            const newStem = newBase.replace(/\.md$/i, '');
            if (oldStem !== newStem) titleUpdated = await retitleAfterRename(fullNewPath, oldStem, newStem);
          } else if (sidecarPath && oldBase !== newBase) {
            titleUpdated = await retitleAfterRename(sidecarPath, oldBase, newBase);
          }
        } catch (e) {
          console.warn('Failed to update title after rename:', e);
        }
      }

      // Rewrite path-based links in other nodes that point at the old location.
      let linksUpdated = 0;
      const nodesDir = path.join(projectPath as string, 'nodes');
      const oldRel = path.relative(nodesDir, fullOldPath).replace(/\\/g, '/');
      const newRel = path.relative(nodesDir, fullNewPath).replace(/\\/g, '/');
      const insideNodes = (rel: string) => rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
      if (insideNodes(oldRel) && insideNodes(newRel)) {
        try {
          linksUpdated = await rewriteInboundLinks(nodesDir, oldRel, newRel, isDir);
        } catch (e) {
          console.warn('Failed to rewrite inbound links after move:', e);
        }
      }

      return { success: true, titleUpdated, linksUpdated };
    } catch (error) {
      console.error('Failed to move file:', error);
      throw error;
    }
  });

  // Utility: path exists check (absolute or project-relative)
  ipc.handle('fs:pathExists', async (_event, somePath: string) => {
    try {
      const projectPath = store.get('currentProjectPath') as string | undefined
      const fullPath = path.isAbsolute(somePath) ? somePath : (projectPath ? path.join(projectPath, somePath) : somePath)
      return existsSync(fullPath)
    } catch {
      return false
    }
  });

  ipc.handle('fs:readProjectFiles', async (_event, projectPath: string) => {
    try {
      const files: Array<{ path: string; isDirectory: boolean }> = [];
      
      async function readDir(dirPath: string, relativePath: string = '') {
        const items = await fs.readdir(dirPath, { withFileTypes: true });
        
        for (const item of items) {
          // Skip hidden files and common directories
          if (item.name.startsWith('.') || item.name === 'node_modules') continue;
          
          // Normalize path to always use forward slashes
          const itemPath = path.join(relativePath, item.name).replace(/\\/g, '/');
          files.push({
            path: itemPath,
            isDirectory: item.isDirectory()
          });
          
          if (item.isDirectory()) {
            await readDir(path.join(dirPath, item.name), itemPath);
          }
        }
      }
      
      await readDir(projectPath);
      return files;
    } catch (error) {
      console.error('Failed to read project files:', error);
      throw error;
    }
  });

  // Project operations
  ipc.handle('project:create', async (_, projectName: string, projectPath: string, projectDescription?: string) => {
    try {
      // Create project directory if it doesn't exist
      if (!existsSync(projectPath)) {
        await mkdir(projectPath, { recursive: true });
      }
      
      // Create Verbweaver project structure
      const verbweaverDir = join(projectPath, '.verbweaver');
      const templatesDir = join(projectPath, 'templates');
      const nodesDir = join(projectPath, 'nodes');
      // const tasksDir = join(projectPath, 'tasks'); // REMOVED
      
      await mkdir(verbweaverDir, { recursive: true });
      await mkdir(templatesDir, { recursive: true }); // Ensure templatesDir is created
      await mkdir(nodesDir, { recursive: true }); // Ensure nodesDir is created
      // await mkdir(tasksDir, { recursive: true }); // REMOVED
      
      // Create project configuration file
      const projectConfig = {
        name: projectName,
        version: app.getVersion(),
        created: new Date().toISOString(),
        verbweaver: {
          version: app.getVersion(),
          type: "project"
        }
      };
      
      await writeFile(
        join(verbweaverDir, 'project.json'),
        JSON.stringify(projectConfig, null, 2),
        'utf-8'
      );
      
      // README.md: do not generate; copy from templates if present

      // Seed templates from the global templates directory if configured
      const userGlobalTemplatesBase = (store.get('globalTemplatesDir') as string) 
        || join(app.getPath('userData'), 'templates');

      // Helper to resolve a source root for templates (dev prefers repo assets)
      const resolveTemplatesSource = async (): Promise<string | null> => {
        const userTemplatesRoot = join(userGlobalTemplatesBase, 'templates');
        const defaults = await resolveTemplatesDefaultsRoot();
        const exists = async (p: string) => { try { await fs.stat(p); return true } catch { return false } };
        if (await exists(userTemplatesRoot)) return userTemplatesRoot;
        if (defaults) return defaults;
        return null;
      };

      // If user's global templates are missing, copy from defaults (repo assets in dev; packaged in prod)
      try {
        const userTemplatesRoot = userGlobalTemplatesBase;
        const packagedDefaults = await resolveTemplatesDefaultsRoot();
        const ensureExists = async (p: string) => { try { await fs.mkdir(p, { recursive: true }); } catch {} };
        const exists = async (p: string) => { try { await fs.stat(p); return true } catch { return false } };
        // Seed if base doesn't exist or lacks compiler/nodes
        const needsSeed = !(await exists(userTemplatesRoot))
          || !(await exists(path.join(userTemplatesRoot, 'compiler')))
          || !(await exists(path.join(userTemplatesRoot, 'nodes')))
          || !(await exists(path.join(userTemplatesRoot, 'project')))
        if (needsSeed && packagedDefaults && await exists(packagedDefaults)) {
          await ensureExists(userTemplatesRoot);
          await copyTree(packagedDefaults, userTemplatesRoot);
        }
      } catch (e) {
        console.warn('Failed to seed user global templates from packaged defaults:', e);
      }

      // Choose source root and copy
      const srcChosen = await resolveTemplatesSource();
      const srcTemplates = srcChosen ?? userGlobalTemplatesBase;

      // README from the global template (Settings → Templates), else the packaged defaults
      try {
        await writeProjectReadme(projectPath, projectName, projectDescription, userGlobalTemplatesBase, true);
      } catch (e) {
        console.warn('Failed to write README from templates:', e);
      }

      async function pathExists(p: string): Promise<boolean> {
        try { await fs.stat(p); return true } catch { return false }
      }

      async function ensureDir(p: string) {
        await fs.mkdir(p, { recursive: true });
      }

      async function copyFileOverwrite(src: string, dst: string) {
        await ensureDir(path.dirname(dst));
        await fs.copyFile(src, dst);
      }

      async function copyTemplatesRecursive(srcRoot: string, dstRoot: string) {
        const entries = await fs.readdir(srcRoot, { withFileTypes: true });
        for (const entry of entries) {
          const srcPath = path.join(srcRoot, entry.name);
          if (entry.isDirectory()) {
            await copyTemplatesRecursive(srcPath, path.join(dstRoot, entry.name));
          } else {
            await copyFileOverwrite(srcPath, path.join(dstRoot, entry.name));
          }
        }
      }

      // Copy only node templates into project/templates/nodes and compiler templates as-is
      const srcNodes = join(srcTemplates, 'nodes');
      if (await pathExists(srcNodes)) {
        await copyTemplatesRecursive(srcNodes, join(templatesDir, 'nodes'));
      } else if (await pathExists(srcTemplates)) {
        // Legacy: if user kept templates/*.md directly, migrate them into templates/nodes/
        const entries = await fs.readdir(srcTemplates, { withFileTypes: true });
        for (const entry of entries) {
          const srcPath = path.join(srcTemplates, entry.name);
          if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
            await copyFileOverwrite(srcPath, join(templatesDir, 'nodes', entry.name));
          }
        }
      }

      // Copy compiler templates subtree if present (handle both rooted-at-base and nested under base/templates)
      let srcCompiler = join(srcTemplates, 'compiler');
      if (!(await pathExists(srcCompiler))) {
        srcCompiler = join(srcTemplates, 'templates', 'compiler');
      }
      if (await pathExists(srcCompiler)) {
        await copyTemplatesRecursive(srcCompiler, join(templatesDir, 'compiler'));
      }

      // Do not auto-generate Empty.md; only copy templates that exist in defaults
      
      // Initialize Git repository
      
      // Try to initialize with main as default branch (Git >= 2.28). Fallback to legacy init.
      await new Promise((resolve) => {
        const gitInitMain = spawn('git', ['init', '-b', 'main'], { 
          cwd: projectPath,
          shell: false 
        });
        
        gitInitMain.on('close', (code: number) => {
          if (code === 0) {
            resolve(code);
            return;
          }
          console.warn('git init -b main failed; falling back to legacy init');
          const gitInit = spawn('git', ['init'], { 
            cwd: projectPath,
            shell: false 
          });
          gitInit.on('close', () => {
            const gitCheckout = spawn('git', ['checkout', '-b', 'main'], { 
              cwd: projectPath,
              shell: false 
            });
            gitCheckout.on('close', () => resolve(code));
            gitCheckout.on('error', () => resolve(code));
          });
          gitInit.on('error', () => resolve(code));
        });
        gitInitMain.on('error', (error: Error) => {
          console.warn('Git not available or init failed:', error);
          resolve(null); // Resolve even if git is not available
        });
      });
      
      // Create initial commit
      try {
        const gitAdd = spawn('git', ['add', '.'], { 
          cwd: projectPath,
          shell: false 
        });
        
        await new Promise((resolve) => {
          gitAdd.on('close', resolve);
          gitAdd.on('error', resolve); // Resolve even on error
        });
        
        const commitMessage = 'Initial commit'; // Add default commit message
        const gitCommit = spawn('git', ['commit', '-m', commitMessage, '--'], { 
          cwd: projectPath,
          shell: false 
        });
        
        await new Promise((resolve) => {
          gitCommit.on('close', resolve);
          gitCommit.on('error', resolve); // Resolve even on error
        });
      } catch (error) {
        console.warn('Git commit failed:', error);
      }
      
      // Set current project path in electron-store for the main process
      setCurrentProject(projectPath);
      // Cache userData path for renderer convenience
      try { store.set('userDataPath', app.getPath('userData')); } catch {}
      
      // Add to recent projects (also in electron-store)
      const recentProjects = store.get('recentProjects', []) as string[];
      const updatedRecentProjects = [projectPath, ...recentProjects.filter(p => p !== projectPath)].slice(0, 10);
      store.set('recentProjects', updatedRecentProjects);

      return projectPath; // Return the project path to the renderer
    } catch (error) {
      console.error('Failed to create project:', error);
      throw error; // Re-throw to be caught by the renderer
    }
  });

  // Re-seed templates for an existing desktop project from the global templates directory
  ipc.handle('project:reseedTemplates', async (_evt, projectPath: string) => {
    try {
      // Validate the target path to prevent misuse: must match current project path
      const current = store.get('currentProjectPath') as string | undefined
      if (!current || !projectPath || (path.resolve(projectPath) !== path.resolve(current))) {
        throw new Error('Invalid project path')
      }
      const templatesDir = join(projectPath, 'templates');
      await fs.mkdir(templatesDir, { recursive: true });

      const userGlobalTemplatesBase = (store.get('globalTemplatesDir') as string)
        || join(app.getPath('userData'), 'templates');

      // Helper to resolve a source root for templates (dev prefers repo assets)
      const resolveTemplatesSource = async (): Promise<string | null> => {
        const defaults = await resolveTemplatesDefaultsRoot();
        const exists = async (p: string) => { try { await fs.stat(p); return true } catch { return false } };
        // Prefer base if it looks like a templates root (has compiler or nodes)
        const baseHasTemplates = (await (async () => {
          const c = path.join(userGlobalTemplatesBase, 'compiler');
          const n = path.join(userGlobalTemplatesBase, 'nodes');
          return (await exists(c)) || (await exists(n));
        })());
        if (baseHasTemplates) return userGlobalTemplatesBase;
        if (defaults) return defaults;
        return userGlobalTemplatesBase; // fallback to base even if empty
      };

      // If user's global templates are missing, seed from defaults before reseed
      try {
        const userTemplatesRoot = join(userGlobalTemplatesBase, 'templates');
        const packagedDefaults = await resolveTemplatesDefaultsRoot();
        const ensureExists = async (p: string) => { try { await fs.mkdir(p, { recursive: true }); } catch {} };
        const exists = async (p: string) => { try { await fs.stat(p); return true } catch { return false } };
        if (!(await exists(userTemplatesRoot)) && packagedDefaults && await exists(packagedDefaults)) {
          await ensureExists(userTemplatesRoot);
          await copyTree(packagedDefaults, userTemplatesRoot);
        }
      } catch (e) {
        console.warn('Failed to seed user global templates from packaged defaults:', e);
      }

      const srcChosen = await resolveTemplatesSource();
      const srcTemplates = srcChosen ?? join(userGlobalTemplatesBase, 'templates');

      async function pathExists(p: string): Promise<boolean> {
        try { await fs.stat(p); return true } catch { return false }
      }
      async function ensureDir(p: string) { await fs.mkdir(p, { recursive: true }); }
      async function copyFileOverwrite(src: string, dst: string) {
        await ensureDir(path.dirname(dst));
        await fs.copyFile(src, dst);
      }
      async function copyRecursive(srcRoot: string, dstRoot: string) {
        const entries = await fs.readdir(srcRoot, { withFileTypes: true });
        for (const entry of entries) {
          const srcPath = path.join(srcRoot, entry.name);
          if (entry.isDirectory()) {
            await copyRecursive(srcPath, path.join(dstRoot, entry.name));
          } else {
            await copyFileOverwrite(srcPath, path.join(dstRoot, entry.name));
          }
        }
      }

      // Copy node templates
      const srcNodes = join(srcTemplates, 'nodes');
      if (await pathExists(srcNodes)) {
        await copyRecursive(srcNodes, join(templatesDir, 'nodes'));
      }

      // Copy compiler templates (ensure default ones exist if missing)
      const srcCompiler = join(srcTemplates, 'compiler');
      const dstCompiler = join(templatesDir, 'compiler');
      if (await pathExists(srcCompiler)) {
        await copyRecursive(srcCompiler, dstCompiler);
      }
      // If compiler folder is still empty/missing, seed minimal defaults for markdown/pdf/docx/html/epub/odt
      try {
        await fs.mkdir(dstCompiler, { recursive: true });
        const fmts = ['markdown','html','pdf','docx','epub','odt'];
        for (const fmt of fmts) {
          const base = join(dstCompiler, fmt);
          await fs.mkdir(base, { recursive: true });
          // minimal simple.md (now schema-driven to match backend defaults)
          const simplePath = join(base, 'simple.md');
          if (!existsSync(simplePath)) {
            const simpleContent = `---\n` +
`title: $title$\n` +
`author: $author$\n` +
`date: $date$\n` +
`variables:\n` +
`  toc:\n` +
`    type: boolean\n` +
`    description: Include a generated table of contents at the top.\n` +
`nodeVariables:\n` +
`  cvss:\n` +
`    type: number\n` +
`    description: Optional CVSS base score if present on a node's metadata.\n` +
`    path: metadata.cvss\n` +
`---\n\n` +
`# $title$\n\n` +
`$if(toc)$\n` +
`## Table of Contents\n` +
`$toc$\n` +
`$endif$\n\n` +
`$for(nodes)$\n` +
`## $nodes.title$\n\n` +
`$nodes.content$\n\n` +
`$if(nodes.vars)$\n` +
`### Variables\n` +
`$for(nodes.vars)$\n` +
`- $it.key$: $it.value$\n` +
`$endfor$\n` +
`$endif$\n\n` +
`$endfor$\n`;
            await fs.writeFile(simplePath, simpleContent, 'utf-8');
          }
          const academicPath = join(base, 'academic.md');
          if (!existsSync(academicPath)) {
            const academicContent = `---\n` +
`title: $title$\n` +
`author: $author$\n` +
`date: $date$\n` +
`variables:\n` +
`  toc:\n` +
`    type: boolean\n` +
`    description: Include a generated table of contents.\n` +
`  includeMetadata:\n` +
`    type: boolean\n` +
`    description: Show each node's metadata under its content.\n` +
`nodeVariables:\n` +
`  cvss_vector:\n` +
`    type: string\n` +
`    description: Optional CVSS v3 vector from node metadata.\n` +
`    path: metadata.cvss_vector\n` +
`  cvss:\n` +
`    type: number\n` +
`    description: Optional CVSS base score from node metadata.\n` +
`    path: metadata.cvss\n` +
`---\n\n` +
`# $title$\n\n` +
`$if(toc)$\n` +
`## Table of Contents\n` +
`$toc$\n` +
`$endif$\n\n` +
`$for(nodes)$\n` +
`## $nodes.title$\n\n` +
`$nodes.content$\n\n` +
`$if(nodes.vars)$\n` +
`### Variables\n` +
`$for(nodes.vars)$\n` +
`- **$it.key$:** $it.value$\n` +
`$endfor$\n` +
`$endif$\n\n` +
`$if(includeMetadata)$\n` +
`$if(nodes.metadata)$\n` +
`### Metadata\n` +
`$for(nodes.metadata)$\n` +
`- **$it.key$:** $it.value$\n` +
`$endfor$\n` +
`$endif$\n` +
`$endif$\n\n` +
`$if(nodes.attachments)$\n` +
`### Attachments\n` +
`$for(nodes.attachments)$\n` +
`- $it.name$ ($it.size$)\n` +
`$endfor$\n` +
`$endif$\n\n` +
`$endfor$\n`;
            await fs.writeFile(academicPath, academicContent, 'utf-8');
          }
          const techPath = join(base, 'technical-report.md');
          if (!existsSync(techPath)) {
            const techContent = `---\n` +
`title: $title$\n` +
`author: $author$\n` +
`date: $date$\n` +
`summary: $summary$\n` +
`variables:\n` +
`  toc:\n` +
`    type: boolean\n` +
`    description: Include a generated table of contents.\n` +
`  summary:\n` +
`    type: string\n` +
`    description: Executive summary paragraph.\n` +
`  changelog:\n` +
`    type: array\n` +
`    item:\n` +
`      type: object\n` +
`      fields:\n` +
`        date: { type: string }\n` +
`        version: { type: string }\n` +
`        author: { type: string }\n` +
`        note: { type: string }\n` +
`  stakeholders:\n` +
`    type: array\n` +
`    item:\n` +
`      type: object\n` +
`      fields:\n` +
`        name: { type: string }\n` +
`        role: { type: string }\n` +
`        contact: { type: string }\n` +
`  raci:\n` +
`    type: array\n` +
`    item:\n` +
`      type: object\n` +
`      fields:\n` +
`        task: { type: string }\n` +
`        r: { type: string }\n` +
`        a: { type: string }\n` +
`        c: { type: string }\n` +
`        i: { type: string }\n` +
`nodeVariables:\n` +
`  appendix:\n` +
`    type: boolean\n` +
`    label: Appendix\n` +
`    description: Treat this node as an appendix section\n` +
`    path: metadata.appendix\n` +
`    default: false\n` +
`nodeVariables:\n` +
`  cvss_vector:\n` +
`    type: string\n` +
`    description: Optional CVSS v3 vector string from node metadata.\n` +
`    path: metadata.cvss_vector\n` +
`  cvss:\n` +
`    type: number\n` +
`    description: Optional CVSS base score from node metadata.\n` +
`    path: metadata.cvss\n` +
`---\n\n` +
`# $title$\n\n` +
`## Executive Summary\n\n` +
`$summary$\n\n` +
`$if(toc)$\n` +
`## Table of Contents\n` +
`$toc$\n` +
`$endif$\n\n` +
`## Document Changelog\n\n` +
`| Date | Version | Author | Change |\n` +
`|------|---------|--------|--------|\n` +
`$for(changelog)$\n` +
`| $it.date$ | $it.version$ | $it.author$ | $it.note$ |\n` +
`$endfor$\n\n` +
`## Stakeholder Registry\n\n` +
`| Name | Role | Contact |\n` +
`|------|------|---------|\n` +
`$for(stakeholders)$\n` +
`| $it.name$ | $it.role$ | $it.contact$ |\n` +
`$endfor$\n\n` +
`## RACI Matrix\n\n` +
`| Task | R | A | C | I |\n` +
`|------|---|---|---|---|\n` +
`$for(raci)$\n` +
`| $it.task$ | $it.r$ | $it.a$ | $it.c$ | $it.i$ |\n` +
`$endfor$\n\n` +
`$for(nodes)$\n` +
`$ifnot(nodes.vars.appendix)$\n` +
`## $nodes.title$\n\n` +
`$nodes.content$\n` +
`$endif$\n` +
`$endfor$\n\n` +
`$if(nodes)$\n` +
`## Appendices\n` +
`$for(nodes)$\n` +
`$if(nodes.vars.appendix)$\n` +
`### $nodes.title$\n\n` +
`$nodes.content$\n` +
`$endif$\n` +
`$endfor$\n` +
`$endif$\n`;
            await fs.writeFile(techPath, techContent, 'utf-8');
          }
        }
      } catch {}

      // Remove legacy flat Empty.md if nodes version exists
      try {
        const flat = join(templatesDir, 'Empty.md');
        const nodes = join(templatesDir, 'nodes', 'Empty.md');
        if (existsSync(flat) && existsSync(nodes)) {
          await fs.unlink(flat);
        }
      } catch {}

      // README: write it only if the project has none (never replace the user's own)
      try {
        let name = path.basename(projectPath);
        let description: string | undefined;
        try {
          const cfg = JSON.parse(await fs.readFile(join(projectPath, '.verbweaver', 'project.json'), 'utf-8'));
          if (typeof cfg?.name === 'string' && cfg.name.trim()) name = cfg.name;
          if (typeof cfg?.description === 'string') description = cfg.description;
        } catch {}
        await writeProjectReadme(projectPath, name, description, userGlobalTemplatesBase, false);
      } catch (e) {
        console.warn('Failed to write README during reseed:', e);
      }

      return { success: true };
    } catch (e) {
      console.error('Failed to reseed templates for desktop project:', e);
      throw e;
    }
  });

  // Seed global templates directory from defaults (repo assets in dev; packaged in prod)
  ipc.handle('templates:seedGlobalDefaults', async (_evt, baseDir?: string) => {
    try {
      const base = baseDir || (store.get('globalTemplatesDir') as string) || join(app.getPath('userData'), 'templates')
      const dstRoot = base
      const defaults = await resolveTemplatesDefaultsRoot()
      if (!defaults) return { success: false, message: 'No defaults found' }
      try { await fs.mkdir(dstRoot, { recursive: true }) } catch {}
      // Always copy defaults (overwrite policy mirrors reseed/new project logic)
      // Copy compiler and nodes into base/templates/**
      const srcCompiler = join(defaults, 'compiler')
      const srcNodes = join(defaults, 'nodes')
      const dstTemplates = join(dstRoot, 'templates')
      try { await fs.mkdir(dstTemplates, { recursive: true }) } catch {}
      if (await (async p => { try { await fs.stat(p); return true } catch { return false } })(srcCompiler)) {
        await copyTree(srcCompiler, join(dstTemplates, 'compiler'))
      }
      if (await (async p => { try { await fs.stat(p); return true } catch { return false } })(srcNodes)) {
        await copyTree(srcNodes, join(dstTemplates, 'nodes'))
      }
      // Also seed project README
      const projectsDefaults = join(defaults, 'projects')
      const projectDst = join(dstRoot, 'project')
      try { await fs.mkdir(projectDst, { recursive: true }) } catch {}
      try {
        const exists = async (p: string) => { try { await fs.stat(p); return true } catch { return false } }
        if (await exists(projectsDefaults)) {
          await copyTree(projectsDefaults, projectDst)
        }
      } catch {}
      return { success: true }
    } catch (e) {
      console.warn('templates:seedGlobalDefaults failed:', e)
      return { success: false, message: String(e) }
    }
  })

  ipc.handle('project:open', async (_, projectPath: string) => {
    try {
      if (!existsSync(projectPath)) {
        throw new Error('Project path does not exist');
      }
      
      // Set current project path in electron-store for the main process
      setCurrentProject(projectPath);
      // Cache userData path in case it wasn't already
      try { store.set('userDataPath', app.getPath('userData')); } catch {}

      // Add to recent projects
      const recentProjects = store.get('recentProjects', []) as string[];
      const updatedProjects = [projectPath, ...recentProjects.filter(p => p !== projectPath)].slice(0, 10);
      store.set('recentProjects', updatedProjects);
      
      // Notify renderer that project is opened so it can update its state
      mainWindow?.webContents.send('project:opened', projectPath);
      // No explicit return value needed here as renderer handles UI update based on event
    } catch (error) {
      console.error('Failed to open project:', error);
      throw error; // Re-throw to be caught by the renderer
    }
  });

  ipc.handle('project:getRecent', async () => {
    return store.get('recentProjects', []) as string[];
  });

  ipc.handle('project:pruneRecent', async () => {
    const recent = (store.get('recentProjects', []) as string[]).filter(p => typeof p === 'string')
    const kept = recent.filter(p => existsSync(p))
    if (kept.length !== recent.length) {
      store.set('recentProjects', kept)
    }
    return kept
  });

  // Graph operations (new)
  ipc.handle('graph:updateNodeMetadata', async (_, filePath: string, metadataChanges: Record<string, any>) => {
    try {
      const projectPath = store.get('currentProjectPath') as string | undefined;
      if (!projectPath) {
        throw new Error('No project path set. Cannot determine absolute file path.');
      }

      // Ensure filePath is absolute. If it's relative, resolve from project root,
      // and if not found, try resolving under the nodes directory (renderer often sends ids relative to nodes/)
      let absoluteFilePath = path.isAbsolute(filePath) ? filePath : path.join(projectPath, filePath);
      if (!existsSync(absoluteFilePath)) {
        const alt = path.join(projectPath, 'nodes', filePath);
        if (existsSync(alt)) {
          absoluteFilePath = alt;
        }
      }

      if (!existsSync(absoluteFilePath)) {
        throw new Error(`File not found: ${absoluteFilePath}`);
      }

      const fileContent = await fs.readFile(absoluteFilePath, 'utf8');
      const { data: frontmatter, content: markdownContent } = matter(fileContent, {
        engines: {
          // Use YAML 1.2-like schema to avoid boolean-ish key coercion and needless quoting
          yaml: {
            parse: (src: string) => jsYaml.load(src, { schema: jsYaml.JSON_SCHEMA }) as any,
            stringify: (data: any) => jsYaml.dump(data, { schema: jsYaml.JSON_SCHEMA, indent: 2, lineWidth: -1 })
          }
        }
      });

      // Merge the changes into the existing frontmatter
      // For node position, metadataChanges would be { position: { x, y } }
      // A deep merge might be better if metadataChanges can be more complex
      const updatedFrontmatter = { ...frontmatter, ...metadataChanges };

      const newFileContent = matter.stringify(markdownContent, updatedFrontmatter, {
        engines: {
          yaml: {
            parse: (src: string) => jsYaml.load(src, { schema: jsYaml.JSON_SCHEMA }) as any,
            stringify: (data: any) => jsYaml.dump(data, { schema: jsYaml.JSON_SCHEMA, indent: 2, lineWidth: -1 })
          }
        }
      });
      await fs.writeFile(absoluteFilePath, newFileContent, 'utf8');
    } catch (error) {
      console.error(`Failed to update node metadata for ${filePath}:`, error);
      throw error; // Re-throw to be caught by the renderer
    }
  });

  ipc.handle('graph:loadData', async () => {
    const projectPath = store.get('currentProjectPath') as string | undefined;
    if (!projectPath) {
      console.error('[graph:loadData] No project path set.');
      throw new Error('No project path set. Cannot load graph data.');
    }

    const nodesDir = path.join(projectPath, 'nodes');
    const graphNodes: any[] = []; // Type later with Shared GraphNode
    const graphEdges: any[] = []; // Type later with Shared GraphEdge
    const pathToId = new Map<string, string>();

    if (!existsSync(nodesDir)) {
      console.warn(`[graph:loadData] Nodes directory does not exist: ${nodesDir}`);
      return { nodes: [], edges: [] }; // Return empty if nodes dir doesn't exist
    }

    async function processDirectory(currentDir: string, relativeBaseDir: string) {
      const entries = await fs.readdir(currentDir, { withFileTypes: true });
      for (const entry of entries) {
        // Skip hidden files and special directories
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;

        const fullEntryPath = path.join(currentDir, entry.name);
        // Make path relative to nodes directory for the graph
        const relativeEntryPath = path.join(relativeBaseDir, entry.name).replace(/\\/g, '/');

        if (entry.isDirectory()) {
          // Only process the directory if it's within nodes
          await processDirectory(fullEntryPath, relativeEntryPath);
        } else if (entry.isFile() && entry.name.endsWith('.md')) {
          try {
            const fileContent = await fs.readFile(fullEntryPath, 'utf8');
            const { data: frontmatter, content: mdContent } = matter(fileContent, {
              engines: {
                yaml: {
                  parse: (src: string) => jsYaml.load(src, { schema: jsYaml.JSON_SCHEMA }) as any,
                  stringify: (data: any) => jsYaml.dump(data, { schema: jsYaml.JSON_SCHEMA, indent: 2, lineWidth: -1 })
                }
              }
            });
            
            // Use frontmatter title if available, otherwise try to derive a better display name from the filename
            let nodeName = frontmatter.title;
            console.log(`[graph:loadData] Processing file: ${entry.name}`);
            console.log(`[graph:loadData] Frontmatter title: "${frontmatter.title}"`);
            console.log(`[graph:loadData] Frontmatter keys:`, Object.keys(frontmatter));
            if (!nodeName) {
              // If no title in frontmatter, try to derive a better name from the filename
              // Remove .md extension and try to convert from slug format back to readable format
              const filenameWithoutExt = entry.name.replace(/\.md$/, '');
              // Convert slug format (e.g., "my-node-name") back to readable format (e.g., "My Node Name")
              nodeName = deslugify(filenameWithoutExt);
              console.log(`[graph:loadData] Derived nodeName from filename: "${nodeName}"`);
            } else {
              console.log(`[graph:loadData] Using frontmatter title: "${nodeName}"`);
            }
            const nodeType = frontmatter.type || 'document';
            const nodePosition = frontmatter.position || undefined;

            graphNodes.push({
              id: relativeEntryPath,
              label: nodeName,
              type: nodeType,
              position: nodePosition,
              data: frontmatter,
              filePath: fullEntryPath,
              created: frontmatter.created || new Date().toISOString(),
              modified: frontmatter.modified || new Date().toISOString(),
              tags: frontmatter.tags || [],
              status: frontmatter.status
            });
            if (frontmatter.id) {
              pathToId.set(relativeEntryPath, String(frontmatter.id));
            }

            // Edge extraction from frontmatter.links (IDs or paths)
            if (frontmatter.links && Array.isArray(frontmatter.links)) {
              frontmatter.links.forEach((linkTarget: string) => {
                if (linkTarget && typeof linkTarget === 'string') {
                  const raw = linkTarget.replace(/\\/g, '/');
                  const isIdLike = /^node-/.test(raw);
                  let targetRef = raw;
                  if (!isIdLike && !/\.md$/i.test(targetRef)) {
                    targetRef += '.md';
                  }
                  const edgeId = `fm-${relativeEntryPath}-${targetRef}`.replace(/[^a-zA-Z0-9-_]/g, '-');
                  graphEdges.push({
                    id: edgeId,
                    source: relativeEntryPath,
                    target: isIdLike ? `__ID__:${raw}` : targetRef,
                    type: 'soft',
                    label: frontmatter.linkLabel || 'links to'
                  });
                }
              });
            }

            // Edge extraction from [[wikilinks]] in mdContent
            const wikilinkRegex = /\[\[([^\]\]]+)\]\]/g;
            let match;
            while ((match = wikilinkRegex.exec(mdContent)) !== null) {
              const linkContent = match[1];
              let targetNodeId = linkContent;
              if (!targetNodeId.endsWith('.md')) {
                targetNodeId += '.md';
              }
              targetNodeId = targetNodeId.replace(/\\/g, '/');
              
              if (relativeEntryPath !== targetNodeId) {
                const edgeId = `wiki-${relativeEntryPath}-${targetNodeId}`.replace(/[^a-zA-Z0-9-_]/g, '-');
                graphEdges.push({
                  id: edgeId,
                  source: relativeEntryPath,
                  target: targetNodeId,
                  type: 'soft',
                  label: 'wikilink'
                });
              }
            }

          } catch (err) {
            console.error(`[graph:loadData] Error processing file ${fullEntryPath}:`, err);
          }
        }
      }
    }

    try {
      // Start processing from the nodes directory with empty relative base
      await processDirectory(nodesDir, '');
      // Resolve any edges that carry ID placeholders to actual paths
      const idToPath = new Map<string, string>();
      pathToId.forEach((id, p) => idToPath.set(id, p));
      for (const e of graphEdges) {
        if (typeof e.target === 'string' && e.target.startsWith('__ID__:')) {
          const id = e.target.slice('__ID__:'.length);
          const p = idToPath.get(id);
          if (p) e.target = p;
        }
      }
      console.log(`[graph:loadData] Loaded ${graphNodes.length} nodes and ${graphEdges.length} edges.`);
      return { nodes: graphNodes, edges: graphEdges };
    } catch (error) {
      console.error('[graph:loadData] Failed to load graph data:', error);
      throw error;
    }
  });

  ipc.handle('graph:createNodeFile', async (_, initialNodeData: Partial<any>) => {
    const projectPath = store.get('currentProjectPath') as string | undefined;
    if (!projectPath) {
      throw new Error('No project path set. Cannot create node file.');
    }
    const nodesDir = path.join(projectPath, 'nodes');
    if (!existsSync(nodesDir)) {
      await fs.mkdir(nodesDir, { recursive: true }); // Ensure nodes directory exists
    }

    const desiredLabel = initialNodeData?.label || initialNodeData?.title || 'Untitled Node';
    let baseFilename = slugify(desiredLabel);
    let filename = `${baseFilename}.md`;
    let counter = 1;
    let filePath = path.join(nodesDir, filename);

    // Ensure filename is unique
    while (existsSync(filePath)) {
      filename = `${baseFilename}-${counter}.md`;
      filePath = path.join(nodesDir, filename);
      counter++;
    }

    const now = new Date().toISOString();
    const frontmatter: any = {
      title: desiredLabel,
      type: initialNodeData?.type || 'document',
      created: now,
      modified: now,
      tags: initialNodeData?.tags || [],
      ...(initialNodeData?.data || {}), // Merge other initial data/metadata
      ...(initialNodeData?.metadata || {}), // Accommodate if metadata is passed separately
    };
    
    console.log(`[graph:createNodeFile] Creating node with desiredLabel: "${desiredLabel}"`);
    console.log(`[graph:createNodeFile] Frontmatter title: "${frontmatter.title}"`);
    console.log(`[graph:createNodeFile] Filename: "${filename}"`);

    // If position is provided, add it to frontmatter
    if (initialNodeData?.position) {
      frontmatter.position = initialNodeData.position;
    }
    // Remove label from frontmatter if it was just used for filename/title
    delete frontmatter.label; 

    const fileContent = matter.stringify('\n# Overview\n\nStart writing your content here...\n', frontmatter, {
      engines: {
        yaml: {
          parse: (src: string) => jsYaml.load(src, { schema: jsYaml.JSON_SCHEMA }) as any,
          stringify: (data: any) => jsYaml.dump(data, { schema: jsYaml.JSON_SCHEMA, indent: 2, lineWidth: -1 })
        }
      }
    });

    try {
      await fs.writeFile(filePath, fileContent, 'utf8');
      
      const relativePath = path.join('nodes', filename).replace(/\\/g, '/');
      
      // Return a structure consistent with what loadGraphData items look like
      return {
        id: relativePath,
        label: frontmatter.title,
        title: frontmatter.title,
        type: frontmatter.type,
        position: frontmatter.position, // Will be undefined if not set
        data: frontmatter, // This is the full frontmatter, frontend maps to node.metadata
        filePath: filePath, // Absolute path
        // Include other fields consistent with GraphNode for the frontend store
        created: frontmatter.created,
        modified: frontmatter.modified,
        tags: frontmatter.tags,
        status: frontmatter.status, // if provided in initialNodeData
      };
    } catch (error) {
      console.error(`Failed to create node file ${filename}:`, error);
      throw error;
    }
  });

  ipc.handle('graph:createNodeFromTemplateFile', async (_, { templateRelativePath, newNodeName, newParentRelativePath, initialMetadata }: { templateRelativePath: string, newNodeName: string, newParentRelativePath: string, initialMetadata: Record<string, any> }) => {
    const projectPath = store.get('currentProjectPath') as string | undefined;
    if (!projectPath) {
      throw new Error('No project path set. Cannot create node from template.');
    }

    // Ensure newParentRelativePath is relative to nodes directory
    const cleanParentPath = newParentRelativePath.replace(/^nodes\/?/, '');
    
    const nodesDir = path.join(projectPath, 'nodes');
    const newNodesParentDir = path.join(nodesDir, cleanParentPath);
    
    // Create nodes directory and parent directory if they don't exist
    if (!existsSync(nodesDir)) {
      await fs.mkdir(nodesDir, { recursive: true });
    }
    if (!existsSync(newNodesParentDir)) {
      await fs.mkdir(newNodesParentDir, { recursive: true });
    }

    // 1. Read the template file
    // Accept multiple relative forms: "templates/nodes/X.md", "templates/X.md" (flattened), or just "X.md"
    const candidates: string[] = [];
    const rel = templateRelativePath.replace(/\\/g, '/');
    if (path.isAbsolute(rel)) {
      candidates.push(rel);
    } else {
      candidates.push(path.join(projectPath, rel));
      // If UI sent flattened path under templates/ (without nodes/), try templates/nodes/
      if (rel.startsWith('templates/') && !rel.startsWith('templates/nodes/')) {
        const rest = rel.substring('templates/'.length);
        candidates.push(path.join(projectPath, 'templates', 'nodes', rest));
      }
      // If UI sent just filename, look under templates/nodes/
      if (!rel.includes('/') && rel.toLowerCase().endsWith('.md')) {
        candidates.push(path.join(projectPath, 'templates', 'nodes', rel));
      }
    }
    let absoluteTemplatePath = candidates.find(p => existsSync(p));
    if (!absoluteTemplatePath) {
      throw new Error(`Template file not found: ${templateRelativePath}`);
    }
    const templateFileContent = await fs.readFile(absoluteTemplatePath, 'utf8');
    const { data: templateFrontmatter, content: templateMarkdownContent } = matter(templateFileContent, {
      engines: {
        yaml: {
          parse: (src: string) => jsYaml.load(src, { schema: jsYaml.JSON_SCHEMA }) as any,
          stringify: (data: any) => jsYaml.dump(data, { schema: jsYaml.JSON_SCHEMA, indent: 2, lineWidth: -1 })
        }
      }
    });

    // 2. Prepare new node's frontmatter
    const now = new Date().toISOString();
    const finalNewNodeName = newNodeName || templateFrontmatter.title || 'Untitled Node from Template';
    
    interface NodeFrontmatter {
      id: string;
      title: string;
      type?: string;
      created: string;
      modified: string;
      description?: string;
      position?: { x: number; y: number };
      tags?: string[];
      status?: string;
      [key: string]: any; // Allow other properties from template
    }

    // Deep clone templateFrontmatter to avoid mutating original
    const safeTemplateFrontmatter = JSON.parse(JSON.stringify(templateFrontmatter || {}));
    const mergedFrontmatter: Record<string, any> = {
      ...safeTemplateFrontmatter,
      ...(initialMetadata || {}),
    };

    // Remove undefined values recursively (js-yaml cannot dump undefined)
    const removeUndefined = (obj: any): any => {
      if (Array.isArray(obj)) {
        return obj.map(removeUndefined);
      } else if (obj && typeof obj === 'object') {
        const result: any = {};
        for (const [k, v] of Object.entries(obj)) {
          if (v === undefined) continue;
          result[k] = removeUndefined(v as any);
        }
        return result;
      }
      return obj;
    };

    const cleanedFrontmatter = removeUndefined(mergedFrontmatter);

    const newNodeFrontmatter: NodeFrontmatter = {
      ...cleanedFrontmatter,
      id: `node-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
      title: finalNewNodeName,
      created: now,
      modified: now,
    };

    // Ensure we don't lose the user-provided title
    // Only use template title if no new name was provided
    if (!newNodeName && templateFrontmatter.title) {
      newNodeFrontmatter.title = templateFrontmatter.title;
    } else if (newNodeName) {
      newNodeFrontmatter.title = newNodeName;
    }
    
    // Ensure type from template is preserved if not overridden
    if (initialMetadata && initialMetadata.type === undefined && templateFrontmatter.type) {
      newNodeFrontmatter.type = templateFrontmatter.type;
    }

    // 3. Process template content (replace placeholders)
    let newNodeMarkdownContent = templateMarkdownContent || '';
    newNodeMarkdownContent = newNodeMarkdownContent.replace(/\{title\}/g, newNodeFrontmatter.title);
    if (newNodeFrontmatter.description) {
      newNodeMarkdownContent = newNodeMarkdownContent.replace(/\{description\}/g, newNodeFrontmatter.description);
    } else {
      newNodeMarkdownContent = newNodeMarkdownContent.replace(/\{description\}/g, '');
    }

    // 4. Determine new node's file path (ensure unique name)
    let baseFilename = slugify(finalNewNodeName);
    let newFilename = `${baseFilename}.md`;
    let counter = 1;
    let newFilePathAbsolute = path.join(newNodesParentDir, newFilename);

    while (existsSync(newFilePathAbsolute)) {
      newFilename = `${baseFilename}-${counter}.md`;
      newFilePathAbsolute = path.join(newNodesParentDir, newFilename);
      counter++;
    }

    const newFileContent = matter.stringify(newNodeMarkdownContent, newNodeFrontmatter, {
      engines: {
        yaml: {
          parse: (src: string) => jsYaml.load(src, { schema: jsYaml.JSON_SCHEMA }) as any,
          stringify: (data: any) => jsYaml.dump(data, { schema: jsYaml.JSON_SCHEMA, indent: 2, lineWidth: -1 })
        }
      }
    });

    try {
      await fs.writeFile(newFilePathAbsolute, newFileContent, 'utf8');
      
      // Create relative path correctly - should be relative to nodes directory
      const relativeToNodesDir = path.relative(nodesDir, newFilePathAbsolute).replace(/\\/g, '/');
      
      return {
        id: relativeToNodesDir,
        label: newNodeFrontmatter.title,
        title: newNodeFrontmatter.title,
        type: newNodeFrontmatter.type || 'document',
        position: newNodeFrontmatter.position,
        data: newNodeFrontmatter,
        filePath: newFilePathAbsolute,
        created: newNodeFrontmatter.created,
        modified: newNodeFrontmatter.modified,
        tags: newNodeFrontmatter.tags || [],
        status: newNodeFrontmatter.status,
      };
    } catch (error) {
      console.error(`Failed to create node file from template ${newFilename}:`, error);
      throw error;
    }
  });

  ipc.handle('graph:deleteNodeFile', async (_, relativeFilePath: string) => {
    const projectPath = store.get('currentProjectPath') as string | undefined;
    if (!projectPath) {
      throw new Error('No project path set. Cannot delete node file.');
    }

    // Normalize to forward slashes for consistency
    const normalizedRel = relativeFilePath.replace(/\\/g, '/');
    const absoluteFilePath = path.join(projectPath, normalizedRel);

    try {
      let deletedNodeId: string | undefined;
      if (existsSync(absoluteFilePath)) {
        try {
          const content = await fs.readFile(absoluteFilePath, 'utf8');
          const parsed = matter(content, {
            engines: {
              yaml: {
                parse: (src: string) => jsYaml.load(src, { schema: jsYaml.JSON_SCHEMA }) as any,
                stringify: (data: any) => jsYaml.dump(data, { schema: jsYaml.JSON_SCHEMA, indent: 2, lineWidth: -1 })
              }
            }
          });
          if (parsed && parsed.data && typeof parsed.data === 'object') {
            deletedNodeId = (parsed.data as any).id;
          }
        } catch (readErr) {
          console.warn(`[graph:deleteNodeFile] Failed to read node before deletion: ${absoluteFilePath}`, readErr);
        }
      }

      // Helper to clean undefined recursively (avoid yaml dump issues elsewhere if reused)
      const removeUndefined = (obj: any): any => {
        if (typeof obj !== 'object' || obj === null) return obj;
        if (Array.isArray(obj)) return obj.map(removeUndefined);
        const out: Record<string, any> = {};
        for (const k of Object.keys(obj)) {
          const v = (obj as any)[k];
          if (v !== undefined) out[k] = removeUndefined(v);
        }
        return out;
      };

      // Scan other nodes and remove backlinks by ID and path variants
      {
        const nodesDir = path.join(projectPath, 'nodes');
        const normRel = normalizedRel;
        const relWithMd = /\.md$/i.test(normRel) ? normRel : `${normRel}.md`;
        const relWithoutMd = /\.md$/i.test(normRel) ? normRel.slice(0, -3) : normRel;
        const removalSet = new Set<string>([
          ...(deletedNodeId ? [deletedNodeId] : []),
          normRel,
          relWithMd,
          relWithoutMd,
        ].filter(Boolean) as string[]);

        const walk = async (dir: string) => {
          const entries = await fs.readdir(dir, { withFileTypes: true });
          for (const entry of entries) {
            if (entry.name.startsWith('.')) continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              await walk(full);
            } else if (entry.isFile() && entry.name.endsWith('.md')) {
              // Skip the file being deleted
              if (path.resolve(full) === path.resolve(absoluteFilePath)) continue;
              try {
                const fc = await fs.readFile(full, 'utf8');
                const parsed = matter(fc, {
                  engines: {
                    yaml: {
                      parse: (src: string) => jsYaml.load(src, { schema: jsYaml.JSON_SCHEMA }) as any,
                      stringify: (data: any) => jsYaml.dump(data, { schema: jsYaml.JSON_SCHEMA, indent: 2, lineWidth: -1 })
                    }
                  }
                });
                const fm = (parsed.data || {}) as any;
                const links: any[] = Array.isArray(fm.links) ? fm.links : [];
                const newLinks = links.filter((l: any) => {
                  try {
                    const s = String(l || '');
                    if (!s) return false; // drop empty
                    if (removalSet.has(s)) return false;
                    const sNorm = s.replace(/\\/g, '/');
                    if (removalSet.has(sNorm)) return false;
                    const sWith = /\.md$/i.test(sNorm) ? sNorm : `${sNorm}.md`;
                    if (removalSet.has(sWith)) return false;
                    const sWithout = /\.md$/i.test(sNorm) ? sNorm.slice(0, -3) : sNorm;
                    if (removalSet.has(sWithout)) return false;
                    return true;
                  } catch { return true; }
                });
                if (newLinks.length !== links.length) {
                  const newFrontmatter = removeUndefined({ ...fm, links: newLinks });
                  const newContent = matter.stringify(parsed.content || '', newFrontmatter, {
                    engines: {
                      yaml: {
                        parse: (src: string) => jsYaml.load(src, { schema: jsYaml.JSON_SCHEMA }) as any,
                        stringify: (data: any) => jsYaml.dump(data, { schema: jsYaml.JSON_SCHEMA, indent: 2, lineWidth: -1 })
                      }
                    }
                  });
                  await fs.writeFile(full, newContent, 'utf8');
                }
              } catch (e) {
                console.warn(`[graph:deleteNodeFile] Failed to update backlinks in ${full}:`, e);
              }
            }
          }
        };
        if (existsSync(nodesDir)) {
          await walk(nodesDir);
        }
      }

      // Delete the node file or directory itself
      if (existsSync(absoluteFilePath)) {
        const stat = await fs.stat(absoluteFilePath)
        if (stat.isDirectory()) {
          // Recursively remove directory
          await fs.rm(absoluteFilePath, { recursive: true, force: true })
          console.log(`[graph:deleteNodeFile] Deleted directory: ${absoluteFilePath}`)
        } else {
          await fs.unlink(absoluteFilePath)
          console.log(`[graph:deleteNodeFile] Deleted file: ${absoluteFilePath}`)
        }
      }

      // Delete potential sidecar metadata file for non-markdown files
      const sidecar = `${absoluteFilePath}.metadata.md`;
      if (existsSync(sidecar)) {
        try { await fs.unlink(sidecar); } catch {}
      }
    } catch (error) {
      console.error(`Failed to delete node file ${absoluteFilePath}:`, error);
      throw error; // Re-throw to be caught by the renderer
    }
  });

  // Git operations (stubs for now - would integrate with simple-git)
  ipc.handle('git:init', async (_, projectPath: string) => {
    
    return new Promise((resolve, reject) => {
      const git = spawn('git', ['init'], { 
        cwd: projectPath,
        shell: false 
      });
      
      git.on('close', (code: number) => {
        if (code === 0) {
          resolve(true);
        } else {
          reject(new Error(`Git init failed with code ${code}`));
        }
      });
      
      git.on('error', (error: Error) => {
        reject(error);
      });
    });
  });

  ipc.handle('git:status', async (_, projectPath: string) => {
    
    return new Promise((resolve, reject) => {
      // Use NUL-delimited porcelain output to robustly parse paths (including nested, spaces, renames)
      const git = spawn('git', ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-z'], { 
        cwd: projectPath,
        shell: false 
      });
      
      const chunks: Buffer[] = [];
      let errorOutput = '';
      
      git.stdout.on('data', (data: Buffer) => {
        chunks.push(Buffer.from(data));
      });
      
      git.stderr.on('data', (data: Buffer) => {
        errorOutput += data.toString();
      });
      
      git.on('close', (code: number) => {
        if (code === 0 || (code === 128 && errorOutput.includes('No commits yet'))) {
          const output = Buffer.concat(chunks).toString('utf8');
          const parts = output.split('\0').filter(Boolean);
          const changes: Array<{ path: string; status: 'added' | 'modified' | 'deleted' }> = [];
          for (let i = 0; i < parts.length; i++) {
            const entry = parts[i];
            // entry format: "XY path"; for renames: "XY oldpath" followed by next token "newpath"
            const statusHeader = entry.slice(0, 2);
            const firstPath = entry.slice(3).trim();
            let filePath = firstPath;
            // Handle rename/copy (R/C) entries where next token is the new path
            if ((statusHeader[0] === 'R' || statusHeader[0] === 'C') && i + 1 < parts.length) {
              filePath = parts[i + 1];
              i++; // consume next token
            }
            let changeType: 'added' | 'modified' | 'deleted' = 'modified';
            if (statusHeader.includes('A') || statusHeader.includes('?')) changeType = 'added';
            else if (statusHeader.includes('D')) changeType = 'deleted';
            changes.push({ path: filePath, status: changeType });
          }
          resolve({ changes, staged: [], untracked: [] });
        } else if (code === 128 && errorOutput.includes('not a git repository')) {
          resolve({ changes: [], staged: [], untracked: [] });
        } else {
          reject(new Error(errorOutput || `Git status failed with code ${code}`));
        }
      });
      
      git.on('error', (error: Error) => {
        reject(error);
      });
    });
  });

  ipc.handle('git:commit', async (_, projectPath: string, message: string, files?: string[]) => {
    
    // First, add files if specified
    if (files && files.length > 0) {
      await new Promise((resolve) => {
        // Only add specified files
        const gitAdd = spawn('git', ['add', '--'].concat(files), { 
          cwd: projectPath,
          shell: false 
        });
        
        let errorOutput = '';
        
        gitAdd.stderr.on('data', (data: Buffer) => {
          errorOutput += data.toString();
        });
        
        gitAdd.on('close', (code: number) => {
          if (code === 0) resolve(true);
          else resolve(false);
        });
        
        gitAdd.on('error', () => resolve(false));
      });
    }
    
    // Then commit only the staged changes
    return new Promise((resolve, reject) => {
      const commitArgs = ['commit', '-m', message];

      const gitCommit = spawn('git', commitArgs, { 
        cwd: projectPath,
        shell: false 
      });
      
      let errorOutput = '';
      
      gitCommit.stderr.on('data', (data: Buffer) => {
        errorOutput += data.toString();
      });
      
      gitCommit.on('close', (code: number) => {
        if (code === 0) {
          resolve(true);
        } else {
          reject(new Error(errorOutput || `Git commit failed with code ${code}`));
        }
      });
      
      gitCommit.on('error', (error: Error) => {
        reject(error);
      });
    });
  });

  ipc.handle('git:push', async (_, projectPath: string) => {
    
    return new Promise((resolve, reject) => {
      const git = spawn('git', ['push'], { 
        cwd: projectPath,
        shell: false 
      });
      
      git.on('close', (code: number) => {
        if (code === 0) {
          resolve(true);
        } else {
          reject(new Error(`Git push failed with code ${code}`));
        }
      });
      
      git.on('error', (error: Error) => {
        reject(error);
      });
    });
  });

  ipc.handle('git:pull', async (_, projectPath: string) => {
    
    return new Promise((resolve, reject) => {
      const git = spawn('git', ['pull'], { 
        cwd: projectPath,
        shell: false 
      });
      
      git.on('close', (code: number) => {
        if (code === 0) {
          resolve(true);
        } else {
          reject(new Error(`Git pull failed with code ${code}`));
        }
      });
      
      git.on('error', (error: Error) => {
        reject(error);
      });
    });
  });

  ipc.handle('git:getBranches', async (_, projectPath: string) => {
    
    return new Promise((resolve, reject) => {
      // First try to get the current branch
      const getCurrentBranch = () => {
        return new Promise<string>((resolve) => {
          const gitRef = spawn('git', ['symbolic-ref', '--short', 'HEAD'], {
            cwd: projectPath,
            shell: false
          });
          
          let currentBranch = '';
          
          gitRef.stdout.on('data', (data: Buffer) => {
            currentBranch = data.toString().trim();
          });
          
          gitRef.on('close', () => {
            resolve(currentBranch || 'main');
          });
          
          gitRef.on('error', () => {
            resolve('main');
          });
        });
      };
      
      const git = spawn('git', ['branch', '-a'], { 
        cwd: projectPath,
        shell: false 
      });
      
      let output = '';
      let errorOutput = '';
      
      git.stdout.on('data', (data: Buffer) => {
        output += data.toString();
      });
      
      git.stderr.on('data', (data: Buffer) => {
        errorOutput += data.toString();
      });
      
      git.on('close', async (code: number) => {
        if (code === 0) {
          // Parse branch output
          const lines = output.trim().split('\n').filter(line => line);
          const branches = lines.map(line => {
            const isCurrent = line.startsWith('*');
            const name = line.replace(/^\*?\s+/, '').trim();
            const isRemote = name.startsWith('remotes/');
            return { 
              name: isRemote ? name.replace('remotes/origin/', '') : name, 
              is_current: isCurrent,
              is_remote: isRemote
            };
          });
          resolve(branches);
        } else if (code === 128 && errorOutput.includes('not a git repository')) {
          // Git repository not initialized - return empty array
          resolve([]);
        } else if (code === 129 || (errorOutput.includes('No commits yet') || errorOutput.includes('does not have any commits yet'))) {
          // No commits yet, but git is initialized
          const currentBranch = await getCurrentBranch();
          resolve([{ name: currentBranch, is_current: true, is_remote: false }]);
        } else {
          reject(new Error(errorOutput || `Git branch failed with code ${code}`));
        }
      });
      
      git.on('error', (error: Error) => {
        reject(error);
      });
    });
  });

  ipc.handle('git:getCommits', async (_, projectPath: string, limit: number = 50) => {
    
    return new Promise((resolve, reject) => {
      const formatString = '%H|%an|%ae|%ad|%s';

      const git = spawn('git', [
        'log',
        `--max-count=${limit}`,
        `--pretty=format:${formatString}`,
        '--date=iso'
      ], {
        cwd: projectPath,
        shell: false
      });
      
      let output = '';
      let errorOutput = '';
      
      git.stdout.on('data', (data: Buffer) => {
        output += data.toString();
      });
      
      git.stderr.on('data', (data: Buffer) => {
        errorOutput += data.toString();
      });
      
      git.on('close', (code: number) => {
        if (code === 0) {
          // Parse commit log
          const lines = output.trim().split('\n').filter(line => line);
          const commits = lines.map(line => {
            const [sha, author, email, date, message] = line.split('|');
            return { sha, author, email, date, message };
          });
          resolve(commits);
        } else if (code === 128 && errorOutput.includes('does not have any commits yet')) {
          // No commits yet - return empty array
          resolve([]);
        } else {
          reject(new Error(errorOutput || `Git log failed with code ${code}`));
        }
      });
      
      git.on('error', (error: Error) => {
        reject(error);
      });
    });
  });

  ipc.handle('git:createBranch', async (_, projectPath: string, branchName: string) => {
    if (typeof branchName !== 'string' || !branchName || branchName.startsWith('-')) {
      throw new Error(`Invalid branch name: ${branchName}`);
    }
    
    return new Promise((resolve, reject) => {
      const git = spawn('git', ['checkout', '-b', branchName], { 
        cwd: projectPath,
        shell: false 
      });
      
      let errorOutput = '';
      
      git.stderr.on('data', (data: Buffer) => {
        errorOutput += data.toString();
      });
      
      git.on('close', (code: number) => {
        if (code === 0) {
          resolve(true);
        } else {
          reject(new Error(errorOutput || `Git create branch failed with code ${code}`));
        }
      });
      
      git.on('error', (error: Error) => {
        reject(error);
      });
    });
  });

  ipc.handle('git:switchBranch', async (_, projectPath: string, branchName: string) => {
    if (typeof branchName !== 'string' || !branchName || branchName.startsWith('-')) {
      throw new Error(`Invalid branch name: ${branchName}`);
    }
    
    return new Promise((resolve, reject) => {
      const git = spawn('git', ['checkout', branchName], { 
        cwd: projectPath,
        shell: false 
      });
      
      let errorOutput = '';
      
      git.stderr.on('data', (data: Buffer) => {
        errorOutput += data.toString();
      });
      
      git.on('close', (code: number) => {
        if (code === 0) {
          resolve(true);
        } else {
          reject(new Error(errorOutput || `Git checkout failed with code ${code}`));
        }
      });
      
      git.on('error', (error: Error) => {
        reject(error);
      });
    });
  });

  ipc.handle('git:getDiff', async (_, projectPath: string, filePath?: string) => {
    
    const args = ['diff'];
    if (filePath) args.push('--', filePath);
    
    return new Promise((resolve, reject) => {
      const git = spawn('git', args, { 
        cwd: projectPath,
        shell: false 
      });
      
      let output = '';
      let errorOutput = '';
      
      git.stdout.on('data', (data: Buffer) => {
        output += data.toString();
      });
      
      git.stderr.on('data', (data: Buffer) => {
        errorOutput += data.toString();
      });
      
      git.on('close', (code: number) => {
        if (code === 0 || code === 1) { // code 1 means there are differences
          resolve(output);
        } else {
          reject(new Error(errorOutput || `Git diff failed with code ${code}`));
        }
      });
      
      git.on('error', (error: Error) => {
        reject(error);
      });
    });
  });

  ipc.handle('git:revert', async (_, projectPath: string, commitSha: string) => {
    if (typeof commitSha !== 'string' || !/^[0-9a-f]{4,64}$/i.test(commitSha)) {
      throw new Error(`Invalid commit SHA: ${commitSha}`);
    }
    return new Promise((resolve, reject) => {
      // Use 'git revert --no-edit <sha>' for a non-interactive revert
      const git = spawn('git', ['revert', '--no-edit', commitSha], {
        cwd: projectPath,
        shell: false
      });

      let errorOutput = '';

      git.stderr.on('data', (data: Buffer) => {
        errorOutput += data.toString();
      });

      git.on('close', (code: number) => {
        if (code === 0) {
          resolve(true);
        } else {
          reject(new Error(errorOutput || `Git revert failed with code ${code}`));
        }
      });

      git.on('error', (error: Error) => {
        reject(error);
      });
    });
  });

  ipc.handle('git:resetHard', async (_, projectPath: string) => {
    return new Promise((resolve, reject) => {
      // Discard all uncommitted changes and untracked files
      const git = spawn('git', ['reset', '--hard'], {
        cwd: projectPath,
        shell: false
      });

      let errorOutput = '';

      git.stderr.on('data', (data: Buffer) => {
        errorOutput += data.toString();
      });

      git.on('close', (code: number) => {
        if (code === 0) {
          // Also clean untracked files for a full reset
          const clean = spawn('git', ['clean', '-fd'], { cwd: projectPath, shell: false });
          let cleanErr = '';
          clean.stderr.on('data', (d: Buffer) => { cleanErr += d.toString(); });
          clean.on('close', (c: number) => {
            if (c === 0) resolve(true);
            else reject(new Error(cleanErr || `Git clean failed with code ${c}`));
          });
          clean.on('error', (e: Error) => reject(e));
        } else {
          reject(new Error(errorOutput || `Git reset --hard failed with code ${code}`));
        }
      });

      git.on('error', (error: Error) => {
        reject(error);
      });
    });
  });

  // System operations
  ipc.handle('shell:openExternal', async (_, url: string) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      await shell.openExternal(url);
    }
  });

  ipc.handle('shell:showItemInFolder', async (_, itemPath: string) => {
    try { shell.showItemInFolder(itemPath); } catch (e) { console.warn('showItemInFolder failed:', e); }
  });

  ipc.handle('shell:openPath', async (_, anyPath: string) => {
    // Open a folder or file path via shell.openPath. It reports failure (e.g. a missing file) by
    // returning an error message rather than throwing; pass it on ('' means success).
    try {
      const error = await shell.openPath(anyPath);
      if (error) console.warn('openPath failed:', error);
      return error;
    } catch (e) {
      console.warn('openPath failed:', e);
      return String((e as Error)?.message || e);
    }
  });

  // Preferences
  ipc.handle('preferences:get', async () => {
    return store.get('preferences', {
      theme: 'system',
      autoSave: true,
      autoSaveInterval: 30,
      gitAuthor: '',
      gitEmail: ''
    });
  });

  ipc.handle('preferences:set', async (_, prefs: any) => {
    store.set('preferences', prefs);
  });

  // Data Locations are only read when the backend starts, so Settings offers a restart after changing them
  ipc.handle('preferences:dataLocations', async () => ({
    defaults: getDataLocationDefaults(),
    active: activeDataLocations,
  }));

  ipc.handle('app:relaunch', async () => {
    app.relaunch();
    app.quit();
  });

  // Backend operations
  ipc.handle('backend:status', async () => {
    return {
      running: backendProcess !== null,
      port: backendPort,
      pid: backendProcess?.pid
    };
  });

  // Store operations (already implemented)
  ipc.handle('get-store-value', async (_, key: string) => {
    return store.get(key);
  });

  ipc.handle('set-store-value', async (_, key: string, value: any) => {
    store.set(key, value);
  });


  ipc.handle('get-app-version', async () => {
    return app.getVersion();
  });

  ipc.handle('fs:downloadFile', async (_event, filePath: string, originalName: string) => {
    try {
      const projectPath = store.get('currentProjectPath');
      if (!projectPath) throw new Error('No project path set');
      
      const fullPath = path.isAbsolute(filePath) ? filePath : path.join(projectPath as string, filePath);
      
      // Check if file exists
      if (!existsSync(fullPath)) {
        throw new Error('File not found');
      }
      
      // Read the file as binary
      const fileBuffer = await fs.readFile(fullPath);
      
      return { 
        success: true, 
        data: fileBuffer,
        filename: originalName,
        mimeType: 'application/octet-stream' // Will be overridden by the frontend
      };
    } catch (error) {
      console.error('Failed to read file for download:', error);
      throw error;
    }
  });

  // Helper function to list docs recursively
  async function listDocsRecursive(dirPath: string): Promise<DocFile[]> {
    const items = await fs.readdir(dirPath, { withFileTypes: true });
    const result: DocFile[] = [];
    
    for (const item of items) {
      if (item.name.startsWith('.')) continue; // Skip hidden files
      
      const fullPath = path.join(dirPath, item.name);
      const relativePath = path.relative(path.join(app.getAppPath(), '..', 'docs'), fullPath);
      
      if (item.isDirectory()) {
        const children = await listDocsRecursive(fullPath);
        result.push({
          name: item.name,
          path: relativePath,
          type: 'directory',
          children
        });
      } else if (item.name.endsWith('.md')) {
        let title = item.name;
        try {
          title = extractDocTitle(await fs.readFile(fullPath, 'utf-8'), item.name);
        } catch (error) {
          console.warn(`Could not read doc title from ${fullPath}:`, error);
        }
        result.push({
          name: item.name,
          path: relativePath,
          type: 'file',
          title
        });
      }
    }
    
    return result;
  }

  // Docs handlers - update these to match the new names
  ipc.handle('docs:list', async () => {
    try {
      const docsPath = path.join(app.getAppPath(), '..', 'docs');
      console.log(`Listing docs from: ${docsPath}`);
      
      const all = await listDocsRecursive(docsPath);
      // Flatten to files only; directories are not shown in the left list UI
      const filesOnly: DocFile[] = [];
      const walk = (nodes: DocFile[]) => {
        for (const n of nodes) {
          if (n.type === 'file') {
            filesOnly.push({ name: n.name, path: n.path, type: 'file', title: n.title ?? n.name });
          }
          if (n.children && n.children.length) walk(n.children);
        }
      };
      walk(all);
      const hidden = await loadDocsHiddenOnDesktop(docsPath);
      const visible = filesOnly.filter((f) => !hidden.has(f.path.replace(/\\/g, '/').toLowerCase()));
      visible.sort(compareDocsForHelp);
      console.log(`Found ${visible.length} docs`);
      return visible;
    } catch (error) {
      console.error('Failed to list docs:', error);
      throw error;
    }
  });
  
  // Resolve a path inside the bundled docs folder, refusing anything that escapes it
  const resolveDocsPath = (relativePath: string, subdir = ''): string => {
    const root = path.resolve(app.getAppPath(), '..', 'docs', subdir);
    const target = path.resolve(root, relativePath);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error('Requested path is outside the documentation folder.');
    }
    return target;
  };

  ipc.handle('docs:read', async (_event, fileName: string) => {
    try {
      const filePath = resolveDocsPath(fileName);
      const docsRoot = resolveDocsPath('.');
      const hidden = await loadDocsHiddenOnDesktop(docsRoot);
      if (hidden.has(path.relative(docsRoot, filePath).replace(/\\/g, '/').toLowerCase())) {
        throw new Error("This document isn't available.");
      }
      console.log(`[main] Reading doc file: ${filePath}`);
      
      // Guard against directories
      const stat = await fs.stat(filePath);
      if (stat.isDirectory()) {
        throw new Error('Requested path is a directory.');
      }
      
      const content = await fs.readFile(filePath, 'utf-8');
      return filterDocForVariant(content, 'desktop');
    } catch (error) {
      console.error('Failed to read doc file:', error);
      throw error;
    }
  });

  // Images referenced by docs (docs/images/<name>), returned as a data URL for the Help view
  const DOC_IMAGE_TYPES: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
  };
  ipc.handle('docs:image', async (_event, imageName: string) => {
    const mime = DOC_IMAGE_TYPES[path.extname(imageName).toLowerCase()];
    if (!mime) throw new Error('Unsupported documentation image type.');
    const data = await fs.readFile(resolveDocsPath(imageName, 'images'));
    return `data:${mime};base64,${data.toString('base64')}`;
  });

  // Dependency checker handlers
  ipc.handle('dependencies:check', async () => {
    try {
      return await checkDependencies();
    } catch (error) {
      console.error('Failed to check dependencies:', error);
      return [];
    }
  });

  ipc.handle('dependencies:openInstallUrl', async (_, url: string) => {
    // Same rule as shell:openExternal: only web pages, never file:// or app protocols (#182)
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      return { success: false, error: 'Only http(s) links can be opened' };
    }
    try {
      await shell.openExternal(url);
      return { success: true };
    } catch (error) {
      console.error('Failed to open install URL:', error);
      return { success: false, error: String(error) };
    }
  });
}

// App event handlers
app.whenReady().then(async () => {
  // Set up security protocols
  protocol.registerFileProtocol('safe-file', (request, callback) => {
    const url = request.url.replace('safe-file://', '');
    const decodedUrl = decodeURIComponent(url);
    try {
      return callback(decodedUrl);
    } catch (error) {
      console.error('ERROR:', error);
    }
  });

  // Start backend server unless skipped
  if (process.env.SKIP_BACKEND !== 'true') {
    try {
      const backendInfo = await startBackend();
      console.log(`Backend started on port ${backendInfo.port} with PID ${backendInfo.pid}`);
      
      // Store backend URL for frontend
      store.set('backendUrl', `http://127.0.0.1:${backendInfo.port}`);
    } catch (error) {
      console.error('Failed to start backend:', error);
      await showBackendStartupError(error);
    }
  } else {
    console.log('Skipping backend startup (SKIP_BACKEND=true)');
    // Use default backend URL for development
    store.set('backendUrl', 'http://127.0.0.1:8000');
  }

  createWindow();
  createMenu();
  setupIpcHandlers();
  setupAutoUpdater();
  // Persist userData path early so renderer can derive defaults
  try { store.set('userDataPath', app.getPath('userData')); } catch {}
  // Initialize default global templates base if not set
  try {
    const existing = store.get('globalTemplatesDir') as string | undefined
    if (!existing || existing === '/templates' || existing === 'templates') {
      store.set('globalTemplatesDir', join(app.getPath('userData'), 'templates'))
    }
  } catch {}
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Ensure backend process is stopped when the app is quitting
app.on('before-quit', () => {
  // Attempt graceful shutdown; prevent default quit until we signal cleanup started
  // but don't block indefinitely. We'll allow Electron to proceed immediately after triggering stop.
  try { void stopBackend(); } catch {}
  // Extra safety on Windows: issue image-based kill a moment later
  if (process.platform === 'win32') {
    try { setTimeout(() => { try { spawn('taskkill', ['/im', 'verbweaver-backend.exe', '/f']); } catch {} }, 500); } catch {}
    try { setTimeout(() => { try { spawn('taskkill', ['/im', 'verbweaver-backend.exe', '/f']); } catch {} }, 1500); } catch {}
    // Also kill by discovered server pid if present
    if (backendServerPid) {
      try { setTimeout(() => { try { spawn('taskkill', ['/pid', String(backendServerPid), '/f']); } catch {} }, 700); } catch {}
    }
    try { setTimeout(() => { killAllBackendsWindows().catch(()=>{}); }, 1200); } catch {}
  }
});

app.on('will-quit', () => {
  projectWatcher.stop();
  try { void stopBackend(); } catch {}
});
app.on('quit', () => {
  if (process.platform === 'win32') {
    try { spawn('taskkill', ['/im', 'verbweaver-backend.exe', '/f']); } catch {}
    try { killAllBackendsWindows().catch(()=>{}); } catch {}
  }
});

// Enumerate all PIDs of verbweaver-backend.exe (and any with command line containing it) and kill them
async function killAllBackendsWindows(): Promise<void> {
  if (process.platform !== 'win32') return;
  const ps = 'Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "verbweaver-backend.exe" -or ($_.CommandLine -like "*verbweaver-backend*") } | Select-Object -ExpandProperty ProcessId';
  const getPids = (): Promise<number[]> => new Promise((resolve) => {
    try {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true }, (err, stdout) => {
        if (err) { resolve([]); return; }
        const lines = String(stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        const ids = lines.map(s => parseInt(s, 10)).filter(n => Number.isFinite(n));
        resolve(Array.from(new Set(ids)));
      });
    } catch { resolve([]); }
  });

  const pids = await getPids();
  if (!pids.length) return;
  for (const pid of pids) {
    try { spawn('taskkill', ['/pid', String(pid), '/f']); } catch {}
  }
}

// Extra safety: stop backend on process exit or termination signals
process.on('exit', () => { try { void stopBackend(); } catch {} });
process.on('SIGINT', () => { try { void stopBackend(); } catch {} process.exit(0); });
process.on('SIGTERM', () => { try { void stopBackend(); } catch {} process.exit(0); });

// Dependency checker service
function buildAugmentedEnvForSpawns(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const isWindows = process.platform === 'win32';
  const pathSeparator = isWindows ? ';' : ':';

  const additions: string[] = [];
  if (process.platform === 'darwin') {
    // Common locations for Homebrew, MacPorts, and TeX binaries on macOS
    additions.push('/usr/local/bin', '/opt/homebrew/bin', '/Library/TeX/texbin', '/opt/local/bin');
  } else if (process.platform === 'linux') {
    // Ensure standard binary locations are present for GUI sessions
    additions.push('/usr/local/bin', '/usr/bin', '/bin', '/snap/bin');
  }

  // Include bundled tools directory, platform subdir, and arch subdir when present
  try {
    const toolsPath = join(process.resourcesPath, 'tools');
    if (existsSync(toolsPath)) {
      const platformDir = process.platform === 'win32' ? 'win' : (process.platform === 'darwin' ? 'mac' : 'linux');
      const platformTools = path.join(toolsPath, platformDir);

      // Determine arch-specific folder naming by platform
      let archSegment: string | null = null;
      if (process.platform === 'darwin') {
        archSegment = process.arch === 'arm64' ? 'arm64' : 'x86_64';
      } else if (process.platform === 'linux') {
        if (process.arch === 'arm64') archSegment = 'arm64';
        else if (process.arch === 'x64') archSegment = 'amd64';
      }

      if (archSegment) {
        const archTools = path.join(platformTools, archSegment);
        if (existsSync(archTools)) additions.unshift(archTools);
      }

      if (existsSync(platformTools)) additions.unshift(platformTools);
      additions.unshift(toolsPath);
    }
  } catch {}

  const currentPath = process.env.PATH || (process.env as any).Path || '';
  const currentParts = currentPath.split(pathSeparator).filter(Boolean);
  const uniqueAdditions = additions.filter(p => !currentParts.includes(p));
  const newPath = [...uniqueAdditions, ...currentParts].join(pathSeparator);

  env.PATH = newPath;
  if (isWindows) {
    // Some Windows environments read Path instead of PATH
    (env as any).Path = newPath;
  }

  return env;
}

// Prefer bundled executable if present; otherwise fall back to system PATH
function resolveBundledExecutable(binaryName: string): string | null {
  try {
    const toolsRoot = join(process.resourcesPath, 'tools');
    if (!existsSync(toolsRoot)) return null;

    const platformDir = process.platform === 'win32' ? 'win' : (process.platform === 'darwin' ? 'mac' : 'linux');
    const platformTools = path.join(toolsRoot, platformDir);

    // Determine arch-specific folder naming by platform
    let archSegment: string | null = null;
    if (process.platform === 'darwin') {
      archSegment = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    } else if (process.platform === 'linux') {
      if (process.arch === 'arm64') archSegment = 'arm64';
      else if (process.arch === 'x64') archSegment = 'amd64';
    }

    const candidates: string[] = [];
    const fileName = process.platform === 'win32' ? `${binaryName}.exe` : binaryName;

    if (archSegment) {
      candidates.push(path.join(platformTools, archSegment, fileName));
    }
    candidates.push(path.join(platformTools, fileName));
    candidates.push(path.join(toolsRoot, fileName));

    for (const c of candidates) {
      if (existsSync(c)) return c;
    }
  } catch {}
  return null;
}

async function checkDependencies(): Promise<DependencyStatus[]> {
  const dependencies: DependencyStatus[] = [];
  
  // Check Pandoc
  try {
    const result = await new Promise<{ success: boolean; version?: string; source?: 'bundled' | 'system' }>((resolve) => {
      const resolvedPath = resolveBundledExecutable('pandoc');
      const pandocCmd = resolvedPath || 'pandoc';
      const child = spawn(pandocCmd, ['--version'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: buildAugmentedEnvForSpawns()
      });
      
      let output = '';
      child.stdout.on('data', (data: Buffer) => {
        output += data.toString();
      });
      
      child.on('close', (code: number) => {
        if (code === 0) {
          const versionMatch = output.match(/pandoc\s+(\d+\.\d+\.\d+)/);
          resolve({ success: true, version: versionMatch?.[1], source: resolvedPath ? 'bundled' : 'system' });
        } else {
          resolve({ success: false });
        }
      });
      
      child.on('error', () => {
        // Fallback on Windows: try execFile if direct spawn fails
        if (process.platform === 'win32' && resolvedPath) {
          try {
            execFile(resolvedPath, ['--version'], { env: buildAugmentedEnvForSpawns() }, (error, stdout) => {
              if (!error) {
                const vm = stdout.match(/pandoc\s+(\d+\.\d+\.\d+)/);
                resolve({ success: true, version: vm?.[1], source: 'bundled' });
              } else {
                resolve({ success: false });
              }
            });
            return;
          } catch {}
        }
        resolve({ success: false });
      });
    });
    
    dependencies.push({
      name: 'Pandoc',
      available: result.success,
      version: result.version,
      source: result.source,
      installUrl: 'https://pandoc.org/installing.html',
      installInstructions: getPandocInstallInstructions()
    });
  } catch (error) {
    dependencies.push({
      name: 'Pandoc',
      available: false,
      installUrl: 'https://pandoc.org/installing.html',
      installInstructions: getPandocInstallInstructions()
    });
  }
  
  // Check PDF engine for PDF support (prefer bundled Tectonic, then xelatex/pdflatex)
  try {
    const checkEngine = async (cmd: string) => {
      return await new Promise<{ success: boolean; version?: string; source?: 'bundled' | 'system' }>((resolve) => {
        const resolvedPath = resolveBundledExecutable(cmd);
        const bin = resolvedPath || cmd;
        const child = spawn(bin, ['--version'], {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: buildAugmentedEnvForSpawns()
        });
        let output = '';
        child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
        child.on('close', (code: number) => {
          if (code === 0) {
            const ver = (output.split('\n')[0] || '').trim();
            resolve({ success: true, version: ver, source: resolvedPath ? 'bundled' : 'system' });
          } else {
            resolve({ success: false });
          }
        });
        child.on('error', () => resolve({ success: false }));
      });
    };
    // Prefer tectonic first if present, then xelatex, then pdflatex
    const tec = await checkEngine('tectonic');
    const xe = tec.success ? tec : await checkEngine('xelatex');
    const pdf = xe.success ? xe : await checkEngine('pdflatex');
    dependencies.push({
      name: 'PDF engine (tectonic/xelatex/pdflatex)',
      available: pdf.success,
      version: pdf.version,
      source: pdf.source,
      installUrl: pdfEngineInstallUrl(),
      installInstructions: process.platform === 'linux'
        ? 'Install TeX Live (e.g., sudo apt-get install texlive texlive-xetex)'
        : (process.platform === 'darwin'
          ? 'Install MacTeX (brew install --cask mactex)'
          : 'Install MiKTeX or TeX Live on Windows. In MiKTeX Console → Settings, set "Install missing packages on-the-fly" to Always.')
    });
  } catch {
    dependencies.push({
      name: 'LaTeX (xelatex/pdflatex)',
      available: false,
      installUrl: pdfEngineInstallUrl(),
      installInstructions: process.platform === 'linux'
        ? 'Install TeX Live (e.g., sudo apt-get install texlive texlive-xetex)'
        : (process.platform === 'darwin'
          ? 'Install MacTeX (brew install --cask mactex)'
          : 'Install MiKTeX or TeX Live on Windows. In MiKTeX Console → Settings, set "Install missing packages on-the-fly" to Always.')
    });
  }
  
  return dependencies;
}

function getPandocInstallInstructions(): string {
  const platform = process.platform;
  
  switch (platform) {
    case 'win32':
      return `Windows Installation:
1. Download from https://pandoc.org/installing.html
2. Or use winget: winget install pandoc
3. Or use Chocolatey: choco install pandoc`;
    
    case 'darwin':
      return `macOS Installation:
1. Use Homebrew: brew install pandoc
2. Or download from https://pandoc.org/installing.html`;
    
    case 'linux':
      return `Linux Installation:
Ubuntu/Debian: sudo apt-get install pandoc
Fedora: sudo dnf install pandoc
Arch: sudo pacman -S pandoc
Or download from https://pandoc.org/installing.html`;
    
    default:
      return 'Please visit https://pandoc.org/installing.html for installation instructions.';
  }
}