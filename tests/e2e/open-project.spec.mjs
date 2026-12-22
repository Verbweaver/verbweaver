/**
 * Opening projects, end to end (#235): opening an existing project never changes its files or its
 * Git history, a folder that isn't a project is only set up if you agree, and setting up keeps the
 * files already there. The tests share one app; each uses its own folders.
 */
import { test as base, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildDesktop, ensureFrontend, launchApp, closeApp, createProject, stopFrontend, git, sleep, GIT_ENV,
} from '../../scripts/lib/electron-app.mjs';

const test = base.extend({
  shared: [async ({}, use) => {
    if (!process.env.E2E_SKIP_BUILD) buildDesktop();
    const frontend = await ensureFrontend({ preview: Boolean(process.env.E2E_PREVIEW) });
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vw-e2e-open-'));
    const { app, win } = await launchApp({ profileDir: path.join(tmp, 'profile') });
    try {
      await use({ app, win, tmp });
    } finally {
      await closeApp(app);
      await stopFrontend(frontend);
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }, { scope: 'worker', timeout: 5 * 60_000 }],
});

const CUSTOM_TEMPLATE = '---\ntitle: My own template\n---\n\nMy own starting layout.\n';

const gitOut = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } }).trim();
const commitCount = (cwd) => Number(gitOut(cwd, 'rev-list', '--count', 'HEAD'));
const lastCommitFiles = (cwd) =>
  gitOut(cwd, '-c', 'core.quotepath=false', 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean);
const read = (...parts) => fs.readFile(path.join(...parts), 'utf8');
const activePath = (win) => win.evaluate(() => window.electronAPI.getRecentProjects().then((r) => r[0]));

/** Click Open Existing Project on the Dashboard and choose `folder`; answer the set-up prompt with
 *  `answer` (a button label). Returns the prompts shown and how many times the app registered it. */
async function openFromDashboard({ app, win }, folder, answer = 'Cancel') {
  await app.evaluate(({ dialog }, [dir, label]) => {
    globalThis.__prompts = [];
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
    dialog.showMessageBox = async (...args) => {
      const options = args[args.length - 1];
      globalThis.__prompts.push({ message: options.message, detail: options.detail, buttons: options.buttons });
      return { response: options.buttons.indexOf(label), checkboxChecked: false };
    };
  }, [folder, answer]);
  let registrations = 0;
  const onRequest = (r) => { if (r.method() === 'POST' && !r.redirectedFrom() && /\/projects\/?$/.test(new URL(r.url()).pathname)) registrations++; };
  win.on('request', onRequest);
  await win.getByRole('link', { name: 'Dashboard', exact: true }).first().click();
  await win.getByRole('button', { name: /Open Existing Project/ }).first().click();
  await sleep(5000); // registration and any Git work run in the background
  win.off('request', onRequest);
  return { prompts: await app.evaluate(() => globalThis.__prompts), registrations };
}

test.describe('Opening projects', () => {
  test('a new project gets one commit, with a .gitignore', async ({ shared }) => {
    const { win, tmp } = shared;
    const project = path.join(tmp, 'Created');
    await win.getByRole('link', { name: 'Dashboard', exact: true }).first().click();
    await win.getByRole('button', { name: /Create New Project/ }).first().click();
    const dialog = win.locator('.fixed.inset-0').last();
    await dialog.locator('input[type="text"], input:not([type])').first().fill('Created');
    await dialog.locator('input[type="text"], input:not([type])').last().fill(project);
    await dialog.getByRole('button', { name: 'Create Project' }).click();
    await expect.poll(() => existsSync(path.join(project, '.git'))).toBe(true);
    await sleep(5000);
    expect(gitOut(project, 'log', '--format=%s')).toBe('Initial commit');
    expect(lastCommitFiles(project)).toEqual(
      expect.arrayContaining(['.gitignore', '.verbweaver/project.json', 'README.md', 'templates/nodes/Basic.md'])
    );
    expect(gitOut(project, 'status', '--porcelain')).toBe('');
  });

  test('opening a cloned project leaves its history and templates alone', async ({ shared }) => {
    const { win, tmp } = shared;
    const source = path.join(tmp, 'Source');
    await createProject(win, { name: 'Source' }, source);
    await fs.writeFile(path.join(source, 'templates', 'nodes', 'Basic.md'), CUSTOM_TEMPLATE);
    git(source, 'add', '-A');
    git(source, 'commit', '-m', 'My own template');
    const clone = path.join(tmp, 'Clone');
    git(tmp, 'clone', '-q', source, clone);
    const head = gitOut(clone, 'rev-parse', 'HEAD');

    for (const expected of [1, 0]) { // the first time on this computer, then again
      const { prompts, registrations } = await openFromDashboard(shared, clone);
      expect.soft(prompts).toEqual([]);
      expect.soft(registrations).toBe(expected);
      expect.soft(await read(clone, 'templates', 'nodes', 'Basic.md')).toBe(CUSTOM_TEMPLATE);
      expect.soft(gitOut(clone, 'log', '--format=%s', `${head}..HEAD`)).toBe('');
      expect.soft(gitOut(clone, 'status', '--porcelain')).toBe('');
    }
    expect(await activePath(win)).toBe(clone);
  });

  test('a folder that is not a project: Cancel changes nothing', async ({ shared }) => {
    const { win, tmp } = shared;
    const plain = path.join(tmp, 'Plain cancel');
    await fs.mkdir(plain);
    await fs.writeFile(path.join(plain, 'notes.txt'), 'notes\n');
    const before = await activePath(win);
    const { prompts, registrations } = await openFromDashboard(shared, plain, 'Cancel');
    expect(prompts).toHaveLength(1);
    expect(prompts[0].buttons).toEqual(['Set Up Project', 'Cancel']);
    expect(registrations).toBe(0);
    expect(await fs.readdir(plain)).toEqual(['notes.txt']);
    expect(await activePath(win)).toBe(before);
  });

  test('a folder that is not a project: Set Up Project adds it in one commit', async ({ shared }) => {
    const { win, tmp } = shared;
    const plain = path.join(tmp, 'Plain setup');
    await fs.mkdir(plain);
    await fs.writeFile(path.join(plain, 'notes.txt'), 'notes\n');
    const { prompts, registrations } = await openFromDashboard(shared, plain, 'Set Up Project');
    expect(prompts).toHaveLength(1);
    expect(registrations).toBe(1);
    expect(commitCount(plain)).toBe(1);
    expect(JSON.parse(await read(plain, '.verbweaver', 'project.json')).name).toBe('Plain setup');
    expect(gitOut(plain, 'status', '--porcelain')).toBe('?? notes.txt');
    expect(await activePath(win)).toBe(plain);
    // It is a project now, so it isn't asked about again
    expect((await openFromDashboard(shared, plain)).prompts).toEqual([]);
    expect(commitCount(plain)).toBe(1);
  });

  test('nodes and templates folders alone are not a project, and setting up keeps their files', async ({ shared }) => {
    const { tmp } = shared;
    const repo = path.join(tmp, 'Other repo');
    await fs.mkdir(path.join(repo, 'templates', 'nodes'), { recursive: true });
    await fs.mkdir(path.join(repo, 'nodes'));
    await fs.writeFile(path.join(repo, 'templates', 'nodes', 'Basic.md'), CUSTOM_TEMPLATE);
    await fs.writeFile(path.join(repo, '.gitignore'), 'README.md\n*.log\n'); // ignores a file we add
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-m', 'Mine');
    await fs.writeFile(path.join(repo, 'nodes', 'draft.md'), 'Not committed yet\n');

    const { prompts } = await openFromDashboard(shared, repo, 'Set Up Project');
    expect(prompts).toHaveLength(1);
    expect(await read(repo, 'templates', 'nodes', 'Basic.md')).toBe(CUSTOM_TEMPLATE);
    expect(await read(repo, '.gitignore')).toBe('README.md\n*.log\n');
    expect(gitOut(repo, 'log', '--format=%s').split('\n')).toEqual(['Add Verbweaver project', 'Mine']);
    expect(lastCommitFiles(repo)).toContain('.verbweaver/project.json');
    expect(gitOut(repo, 'status', '--porcelain')).toBe('?? nodes/');
  });
});
