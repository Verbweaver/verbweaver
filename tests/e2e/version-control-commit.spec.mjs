/**
 * Choosing what to commit on the Version Control page, end to end (#247). The tests share one app;
 * each uses its own project.
 */
import { test as base, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildDesktop, ensureFrontend, launchApp, closeApp, stopFrontend, openProject, git, GIT_ENV,
} from '../../scripts/lib/electron-app.mjs';

const test = base.extend({
  shared: [async ({}, use) => {
    if (!process.env.E2E_SKIP_BUILD) buildDesktop();
    const frontend = await ensureFrontend({ preview: Boolean(process.env.E2E_PREVIEW) });
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vw-e2e-commit-'));
    const shared = { tmp, profileDir: path.join(tmp, 'profile') };
    Object.assign(shared, await launchApp(shared));
    try {
      await use(shared);
    } finally {
      await closeApp(shared.app);
      await stopFrontend(frontend);
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }, { scope: 'worker', timeout: 5 * 60_000 }],
});

const out = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } }).trim();
const committed = (cwd) => out(cwd, 'show', '--name-status', '--no-renames', '--format=', 'HEAD').split('\n').sort();
const text = (title) => `---\ntitle: ${title}\n---\n\nText of ${title}\n`;

/** A project with pages A, B and C committed. `change` then edits it before it is opened. */
async function setUp({ win, tmp }, name, change) {
  const project = path.join(tmp, name);
  const nodes = path.join(project, 'nodes');
  await fs.mkdir(nodes, { recursive: true });
  await fs.mkdir(path.join(project, '.verbweaver'));
  await fs.writeFile(path.join(project, '.verbweaver', 'project.json'), JSON.stringify({ name }));
  for (const p of ['A', 'B', 'C']) await fs.writeFile(path.join(nodes, `${p}.md`), text(p));
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'Start');
  await change(nodes);
  await openProject(win, project, 1500);
  await win.getByRole('link', { name: 'Version Control', exact: true }).first().click();
  await expect(win.getByText(project, { exact: true })).toBeVisible();
  return { project, nodes };
}

const button = (win, name) => win.getByRole('button', { name, exact: true });
const tick = (win, file) => win.getByRole('checkbox', { name: file, exact: true });
async function commit(win, message) {
  await win.getByPlaceholder('Commit message...').fill(message);
  await win.getByRole('button', { name: /^Commit \(\d+\)$/ }).click();
  // In the history, not the message box or the project's name
  await expect(win.locator('p.font-medium').getByText(message, { exact: true })).toBeVisible();
}

test.describe('Choosing what to commit', () => {
  test('Select All, Clear All, and part of the list', async ({ shared }) => {
    const { win } = shared;
    const { project } = await setUp(shared, 'Select', async (nodes) => {
      await fs.writeFile(path.join(nodes, 'A.md'), 'Edited');
      await fs.rm(path.join(nodes, 'B.md'));
      await fs.writeFile(path.join(nodes, 'New.md'), 'New');
    });
    await button(win, 'Select All').click();
    await expect(win.getByText('3 of 3 selected')).toBeVisible();
    await button(win, 'Clear All').click();
    await expect(win.getByText('0 of 3 selected')).toBeVisible();
    await expect(button(win, 'Commit')).toBeDisabled();
    await button(win, 'Select All').click();
    await tick(win, 'nodes/New.md').uncheck();
    await expect(button(win, 'Select All')).toBeVisible();
    await commit(win, 'Part');
    expect(committed(project)).toEqual(['D\tnodes/B.md', 'M\tnodes/A.md']);
    expect(out(project, 'status', '--porcelain')).toBe('?? nodes/New.md');
    await expect(win.getByText('0 of 1 selected')).toBeVisible();

    await button(win, 'Select All').click();
    await commit(win, 'Rest');
    await expect(win.getByText('No changes to commit')).toBeVisible();
    await expect(button(win, 'Select All')).toHaveCount(0);
  });

  test('ticks do not outlive their files or their project', async ({ shared }) => {
    const { win } = shared;
    const { project, nodes } = await setUp(shared, 'Stale', async (dir) => {
      await fs.writeFile(path.join(dir, 'A.md'), 'Edited');
      await fs.writeFile(path.join(dir, 'New.md'), 'New');
    });
    await button(win, 'Select All').click();
    await fs.rm(path.join(nodes, 'New.md'));
    await button(win, 'Refresh').click();
    await expect(win.getByText('1 of 1 selected')).toBeVisible();
    await commit(win, 'Only A');
    expect(committed(project)).toEqual(['M\tnodes/A.md']);

    await fs.writeFile(path.join(nodes, 'A.md'), 'Edited again');
    await button(win, 'Refresh').click();
    await tick(win, 'nodes/A.md').check();
    await setUp(shared, 'Stale 2', (dir) => fs.writeFile(path.join(dir, 'A.md'), 'Edited'));
    await expect(win.getByText('0 of 1 selected')).toBeVisible();
  });

  test('a moved page is committed whole', async ({ shared }) => {
    const { win } = shared;
    const { project } = await setUp(shared, 'Moved', (nodes) =>
      fs.rename(path.join(nodes, 'A.md'), path.join(nodes, 'Moved.md')));
    await button(win, 'Select All').click();
    await commit(win, 'Move A');
    expect(committed(project)).toEqual(['A\tnodes/Moved.md', 'D\tnodes/A.md']);
    expect(out(project, 'status', '--porcelain')).toBe('');
  });

  test('hundreds of files, more than fit on a Windows command line', async ({ shared }) => {
    const { win } = shared;
    const { project } = await setUp(shared, 'Many', (nodes) => Promise.all(
      Array.from({ length: 600 }, (_, i) =>
        fs.writeFile(path.join(nodes, `Chapter ${i} - A fairly ordinary page title for a book.md`), text(i)))));
    await button(win, 'Select All').click();
    await expect(win.getByText('600 of 600 selected')).toBeVisible();
    await commit(win, 'Many');
    expect(committed(project)).toHaveLength(600);
    expect(out(project, 'status', '--porcelain')).toBe('');
  });

  test('seeing what changed, with a guide to reading it', async ({ shared }) => {
    const { win } = shared;
    await setUp(shared, 'Diff', async (nodes) => {
      await fs.writeFile(path.join(nodes, 'A.md'), text('A').replace('Text of A', 'New words'));
      await fs.writeFile(path.join(nodes, 'New.md'), 'A new page\n');
    });
    const open = async (file) => {
      await win.getByRole('checkbox', { name: file, exact: true }).locator('..').getByTitle('See what changed').click();
      const dialog = win.getByRole('dialog', { name: `Changes in ${file}` });
      await expect(dialog.locator('.view-lines')).toContainText('@@');
      return dialog;
    };
    const guide = (dialog) => dialog.getByRole('complementary', { name: 'How to read this' });

    let dialog = await open('nodes/A.md');
    await expect(guide(dialog)).toContainText('Text you added');
    // One line each; the "+++" and "---" headers are not coloured
    await expect(dialog.locator('.view-overlays .diff-line-added')).toHaveCount(1);
    await expect(dialog.locator('.view-overlays .diff-line-removed')).toHaveCount(1);
    await dialog.getByTitle('Close the guide').click();
    await expect(guide(dialog)).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close' }).click();

    dialog = await open('nodes/New.md'); // not in Git yet; the guide stays closed
    await expect(dialog.locator('.view-lines')).toContainText('A new page');
    await expect(guide(dialog)).toHaveCount(0);
    await dialog.getByTitle('Show how to read this').click();
    await guide(dialog).getByRole('button', { name: 'Open in Help' }).click();
    await expect(win.getByRole('heading', { name: 'Seeing what changed' })).toBeInViewport();
  });

  test('names with special characters match only that file', async ({ shared }) => {
    const { win } = shared;
    const { project } = await setUp(shared, 'Names', async (nodes) => {
      for (const f of ['Part [1].md', 'Part 1.md', 'Caf\u00e9.md']) await fs.writeFile(path.join(nodes, f), 'x');
    });
    await tick(win, 'nodes/Part [1].md').check();
    await tick(win, 'nodes/Caf\u00e9.md').check();
    await commit(win, 'Two');
    expect(out(project, '-c', 'core.quotepath=false', 'show', '--name-only', '--format=', 'HEAD').split('\n').sort())
      .toEqual(['nodes/Caf\u00e9.md', 'nodes/Part [1].md']);
    expect(out(project, 'status', '--porcelain')).toBe('?? "nodes/Part 1.md"');
  });
});
