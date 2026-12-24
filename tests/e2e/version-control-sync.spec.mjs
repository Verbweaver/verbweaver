/**
 * Version Control with an online copy, end to end (#245, #246): new versions are noticed, pulls
 * combine both sides, conflicts are undone and resolved per file, and failures say what went wrong.
 * The tests share one app; each gets its own bare "online" repository and two clones: `mine`, open
 * in the app, and `other`, someone else's computer.
 */
import { test as base, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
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
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vw-e2e-sync-'));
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
const page = (title, body) => `---\nid: ${title}\ntitle: ${title}\n---\n\n${body}\n`;
const A = 'nodes/A.md';
const B = 'nodes/B.md';
const isMerging = (repo) => existsSync(path.join(repo, '.git', 'MERGE_HEAD'));

/** `sub` puts the project in a subfolder of the repository, beside a shared file. */
async function setUp(tmp, name, { sub = '' } = {}) {
  const dir = path.join(tmp, name);
  const remote = path.join(dir, 'online.git');
  const seed = path.join(dir, 'seed');
  await fs.mkdir(path.join(seed, sub, 'nodes'), { recursive: true });
  await fs.mkdir(path.join(seed, sub, '.verbweaver'));
  await fs.writeFile(path.join(seed, sub, '.verbweaver', 'project.json'), JSON.stringify({ name }));
  await fs.writeFile(path.join(seed, sub, A), page('A', 'Original A'));
  await fs.writeFile(path.join(seed, sub, B), page('B', 'Original B'));
  await fs.writeFile(path.join(seed, 'shared.txt'), 'original\n');
  git(seed, 'init', '-q', '-b', 'main');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'Start');
  git(dir, 'clone', '-q', '--bare', seed, remote);
  const [mine, other] = ['mine', 'other'].map((n) => path.join(dir, `${name} ${n}`));
  for (const clone of [mine, other]) git(dir, 'clone', '-q', remote, clone);
  return { remote, mine, other, project: path.join(mine, sub) };
}

const write = (repo, file, text) => fs.writeFile(path.join(repo, file), text);
const read = (repo, file) => fs.readFile(path.join(repo, file), 'utf8');

async function commit(repo, files, message, { push = false } = {}) {
  for (const [file, text] of Object.entries(files)) {
    if (text === null) await fs.rm(path.join(repo, file));
    else await write(repo, file, text);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message);
  if (push) git(repo, 'push', '-q');
}

async function openVersionControl(win, project) {
  await openProject(win, project, 1500);
  await showVersionControl(win);
  await expect(win.getByText(project, { exact: true })).toBeVisible();
}
const showVersionControl = async (win) => {
  await win.getByRole('link', { name: 'Version Control', exact: true }).first().click();
  await expect(win.getByRole('heading', { name: 'Version Control' })).toBeVisible();
};

const notice = (win) => win.getByTestId('remote-status');
const pullButton = (win) => win.getByRole('button', { name: /^Pull( \(\d+\))?$/ }).last();
const sidePull = (win) => win.getByRole('button', { name: /^Pull( \(\d+\))?$/ }).first();
const pushButton = (win) => win.getByRole('button', { name: /^Push( \(\d+\))?$/ });
const conflictDialog = (win) => win.getByRole('dialog', { name: 'Choose which changes to keep' });
const choose = (win, file, choice) =>
  conflictDialog(win).getByRole('group', { name: file }).getByLabel(choice).check();
const continueButton = (win) => conflictDialog(win).getByRole('button', { name: 'Continue' });
// Monaco adds empty role="alert" elements to every page, so look for ours by its button
const problem = (win) => win.getByRole('alert').filter({ has: win.getByRole('button', { name: 'Dismiss' }) });
const mergeNotice = (win) => win.getByRole('region', { name: 'Combining changes' });

const banner = (win) => win.getByTestId('file-sync-banner');
const openInViewer = (win, file) =>
  win.evaluate((f) => { window.location.hash = `#/viewer?file=${encodeURIComponent(f)}`; }, file);
const openInEditor = (win, project, file) =>
  win.evaluate((f) => { window.location.hash = `#/editor/${encodeURIComponent(f)}`; }, `${project}/${file}`);

/** Both sides change A and B differently, then the app pulls. */
async function conflict(shared, name, theirs = {}, mineFiles = {}, options) {
  const repos = await setUp(shared.tmp, name, options);
  const at = (file) => path.posix.join(options?.sub ?? '', file);
  await commit(repos.other, { [at(A)]: page('A', 'Their A'), [at(B)]: page('B', 'Their B'), ...theirs }, 'Theirs', { push: true });
  await commit(repos.mine, { [at(A)]: page('A', 'My A'), [at(B)]: page('B', 'My B'), ...mineFiles }, 'Mine');
  const head = out(repos.mine, 'rev-parse', 'HEAD');
  await openVersionControl(shared.win, repos.project);
  await sidePull(shared.win).click();
  await expect(conflictDialog(shared.win)).toBeVisible();
  return { ...repos, head };
}

function expectUntouched({ mine, head }) {
  expect(isMerging(mine)).toBe(false);
  expect(out(mine, 'rev-parse', 'HEAD')).toBe(head);
  expect(out(mine, 'status', '--porcelain')).toBe('');
}

test.describe('Version Control with an online copy', () => {
  test('new versions show on open and on refresh, and Pull gets them', async ({ shared }) => {
    const { win } = shared;
    const { mine, other } = await setUp(shared.tmp, 'Notice');
    await commit(other, { [A]: page('A', 'Second A') }, 'Second', { push: true });
    await openVersionControl(win, mine);
    await expect(notice(win)).toContainText('1 new version to pull');
    await expect(sidePull(win)).toHaveText('Pull (1)');
    expect(await read(mine, A)).toContain('Original A'); // checking changes no files

    await commit(other, { [B]: page('B', 'Third B') }, 'Third', { push: true });
    await win.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(notice(win)).toContainText('2 new versions to pull');
    await pullButton(win).click();
    await expect(notice(win)).toContainText('No new versions to pull. Last checked at');
    await expect(sidePull(win)).toHaveText('Pull');
    expect(await read(mine, B)).toContain('Third B');
    await expect(win.getByText('Third', { exact: true })).toBeVisible();
  });

  test('changes on both sides that do not overlap are combined, whatever the pull settings', async ({ shared }) => {
    const { win } = shared;
    const { mine, other } = await setUp(shared.tmp, 'Combine');
    git(mine, 'config', 'pull.ff', 'only');
    git(mine, 'config', 'merge.ff', 'only');
    await commit(other, { [A]: page('A', 'Their A') }, 'Theirs', { push: true });
    await commit(mine, { [B]: page('B', 'My B') }, 'Mine');
    await openVersionControl(win, mine);
    await expect(pushButton(win)).toHaveText('Push (1)');

    await test.step('Push explains that a pull is needed', async () => {
      await pushButton(win).click();
      await expect(problem(win)).toContainText('Pull first, then push again');
    });
    await sidePull(win).click();
    await expect.poll(() => read(mine, A)).toContain('Their A');
    expect(await read(mine, B)).toContain('My B');
    await expect(pushButton(win)).toHaveText('Push (2)');
    await expect(problem(win)).toHaveCount(0);
    await pushButton(win).click();
    await expect(pushButton(win)).toHaveText('Push');
    expect(out(mine, 'status', '-sb')).toBe('## main...origin/main');
  });

  test('a conflict changes nothing until each file has a choice', async ({ shared }) => {
    const { win } = shared;
    const repos = await conflict(shared, 'Choose');
    expectUntouched(repos);
    await expect(continueButton(win)).toBeDisabled();
    await choose(win, A, 'Keep mine');
    await expect(continueButton(win)).toBeDisabled();
    await conflictDialog(win).getByRole('button', { name: 'Cancel' }).click();
    expectUntouched(repos);

    await sidePull(win).click();
    await choose(win, A, 'Keep mine');
    await choose(win, B, 'Use theirs');
    await continueButton(win).click();
    await expect(conflictDialog(win)).toHaveCount(0);
    expect(await read(repos.mine, A)).toBe(page('A', 'My A'));
    expect(await read(repos.mine, B)).toBe(page('B', 'Their B'));
    expect(isMerging(repos.mine)).toBe(false);
    expect(out(repos.mine, 'status', '--porcelain')).toBe('');
    expect(out(repos.mine, 'log', '-1', '--format=%B')).toBe('Merge changes from origin/main');
    expect(out(repos.mine, 'rev-list', '--count', 'HEAD..origin/main')).toBe('0');
  });

  test('files deleted on one side can be kept or deleted', async ({ shared }) => {
    const { win } = shared;
    const { mine } = await conflict(shared, 'Deleted', { [B]: null }, { [A]: null });
    const dialog = conflictDialog(win);
    await expect(dialog).toContainText('You deleted this file; they changed it.');
    await expect(dialog).toContainText('They deleted this file; you changed it.');
    await expect(dialog.getByLabel('Combine in the Editor')).toHaveCount(0);
    await choose(win, A, 'Keep mine');
    await choose(win, B, 'Keep mine');
    await continueButton(win).click();
    await expect(dialog).toHaveCount(0);
    expect(existsSync(path.join(mine, A))).toBe(false);
    expect(await read(mine, B)).toContain('My B');
    expect(out(mine, 'status', '--porcelain')).toBe('');
  });

  test('editing by hand: finish, cancel, and restarting the app in between', async ({ shared }) => {
    const { mine, head } = await conflict(shared, 'By hand');
    let { win } = shared;
    const startEditing = async () => {
      await choose(win, A, 'Combine in the Editor');
      await choose(win, B, 'Use theirs');
      await continueButton(win).click();
      await expect(mergeNotice(win)).toContainText(A);
    };
    await startEditing();
    expect(await read(mine, A)).toMatch(/<<<<<<< [\s\S]*My A[\s\S]*Their A[\s\S]*>>>>>>> /);
    for (const button of [sidePull(win), pushButton(win), win.getByRole('button', { name: 'Reset' })]) {
      await expect(button).toBeDisabled();
    }

    await test.step('Finish is refused while markers remain', async () => {
      await mergeNotice(win).getByRole('button', { name: 'Finish' }).click();
      await expect(problem(win)).toContainText('need to choose a version');
      expect(isMerging(mine)).toBe(true);
    });

    await test.step('Cancel puts everything back', async () => {
      await mergeNotice(win).getByRole('button', { name: 'Undo Pull' }).click();
      await win.getByRole('button', { name: 'Undo Pull' }).last().click();
      await expect(mergeNotice(win)).toHaveCount(0);
      expectUntouched({ mine, head });
    });

    await sidePull(win).click();
    await startEditing();

    await test.step('Still there after a restart', async () => {
      await closeApp(shared.app);
      Object.assign(shared, await launchApp(shared));
      win = shared.win;
      await openVersionControl(win, mine);
      await expect(mergeNotice(win)).toContainText(A);
    });

    await test.step('Combine the page in the Editor, then finish', async () => {
      await expect(mergeNotice(win)).toContainText('Needs your choices');
      await mergeNotice(win).getByRole('button', { name: 'Open in Editor' }).click();
      const panel = win.getByRole('region', { name: 'Combine changes' });
      await expect(panel).toContainText('Your version');
      await expect(panel).toContainText('Their A');
      await panel.getByRole('button', { name: 'Keep both' }).click();
      await expect(panel).toContainText('This page is ready');
      await panel.getByRole('button', { name: 'Save and Go to Version Control' }).click();
      await expect(mergeNotice(win)).toContainText('Ready');
      expect(await read(mine, A)).toBe(page('A', 'My A\nTheir A'));
      await mergeNotice(win).getByRole('button', { name: 'Finish' }).click();
      await expect(mergeNotice(win)).toHaveCount(0);
      expect(isMerging(mine)).toBe(false);
      expect(out(mine, 'show', `HEAD:${A}`)).toContain('My A\nTheir A');
      expect(out(mine, 'show', `HEAD:${B}`)).toContain('Their B');
      expect(out(mine, 'status', '--porcelain')).toBe('');
    });
  });

  test('a page with conflicting details is not rewritten by other views', async ({ shared }) => {
    const { win } = shared;
    const details = (status) => `---\nid: A\ntitle: A\ntask:\n  status: ${status}\n---\n\nText\n`;
    const { mine } = await conflict(shared, 'Details', { [A]: details('done') }, { [A]: details('review') });
    await choose(win, A, 'Combine in the Editor');
    await choose(win, B, 'Keep mine');
    await continueButton(win).click();
    await expect(mergeNotice(win)).toBeVisible();
    const before = await read(mine, A);
    await win.getByRole('link', { name: 'Graph', exact: true }).first().click();
    const node = win.locator(`.react-flow__node[data-id="${A}"]`);
    await node.click({ button: 'right' });
    await win.getByRole('button', { name: 'Lock position' }).click();
    await expect(win.getByText('This page has two versions to combine. Open it in the Editor first.')).toBeVisible();
    expect(await read(mine, A)).toBe(before);
  });

  test('several places in one page, including its details', async ({ shared }) => {
    const { win } = shared;
    const body = (title, first, last) => `---\nid: A\ntitle: ${title}\n---\n\n${first}\n\nsame 1\n\nsame 2\n\nsame 3\n\n${last}\n`;
    const { mine } = await conflict(shared, 'Places',
      { [A]: body('Theirs', 'their start', 'their end') }, { [A]: body('Mine', 'my start', 'my end') });
    await choose(win, A, 'Combine in the Editor');
    await choose(win, B, 'Keep mine');
    await expect(conflictDialog(win)).toContainText('What happens next');
    await continueButton(win).click();
    await mergeNotice(win).getByRole('button', { name: 'Open in Editor' }).click();
    const panel = win.getByRole('region', { name: 'Combine changes' });
    await expect(panel).toContainText("the page's details");
    await expect(panel.getByRole('button', { name: 'Keep both' })).toHaveCount(0);
    while (await panel.getByRole('button', { name: 'Keep theirs' }).count()) {
      const heading = await panel.locator('p').first().textContent();
      const details = (await panel.textContent()).includes("the page's details");
      await panel.getByRole('button', { name: details ? 'Keep theirs' : 'Keep mine' }).click();
      await expect(panel.locator('p').first()).not.toHaveText(heading);
    }
    await panel.getByRole('button', { name: 'Save and Go to Version Control' }).click();
    await mergeNotice(win).getByRole('button', { name: 'Finish' }).click();
    await expect(mergeNotice(win)).toHaveCount(0);
    const result = await read(mine, A);
    expect(result).toContain('title: Theirs');
    expect(result).toContain('my end');
    expect(result).not.toMatch(/<<<<<<<|=======|>>>>>>>/);
    expect(out(mine, 'status', '--porcelain')).toBe('');
  });

  test('uncommitted edits are kept, and the message names the file', async ({ shared }) => {
    const { win } = shared;
    const { mine, other } = await setUp(shared.tmp, 'Dirty');
    await commit(other, { [A]: page('A', 'Their A') }, 'Theirs', { push: true });
    await write(mine, A, page('A', 'Not committed'));
    await openVersionControl(win, mine);
    await sidePull(win).click();
    await expect(problem(win)).toContainText('Commit them, then pull again');
    await expect(problem(win)).toContainText(A);
    expect(await read(mine, A)).toContain('Not committed');
    expect(isMerging(mine)).toBe(false);
  });

  test('a branch made in the app can be pushed', async ({ shared }) => {
    const { win } = shared;
    const { mine, remote } = await setUp(shared.tmp, 'Branch');
    await openVersionControl(win, mine);
    await win.getByRole('button', { name: 'New Branch' }).click();
    await win.getByPlaceholder('Branch name...').fill('idea');
    await win.getByRole('button', { name: 'Create Branch' }).click();
    await expect(win.getByRole('button', { name: 'idea', exact: true })).toBeVisible();
    await commit(mine, { [A]: page('A', 'An idea') }, 'Idea');
    await sidePull(win).click();
    await expect(problem(win)).toContainText('not in the online copy yet');
    await pushButton(win).click();
    await expect.poll(() => out(remote, 'branch', '--list', 'idea')).toContain('idea');
    await expect(notice(win)).toContainText('No new versions to pull');
  });

  test('no online copy, and one that cannot be reached', async ({ shared }) => {
    const { win } = shared;
    const { mine } = await setUp(shared.tmp, 'Offline');
    git(mine, 'remote', 'set-url', 'origin', 'http://127.0.0.1:9/none.git');
    await openVersionControl(win, mine);
    await expect(notice(win)).toContainText("Couldn't check for new versions. Could not reach the online copy");
    await expect(problem(win)).toHaveCount(0); // a failed check is only a quiet note
    await expect(win.getByText('Start', { exact: true })).toBeVisible();
    await sidePull(win).click();
    await expect(problem(win)).toContainText('Could not reach the online copy');

    git(mine, 'remote', 'remove', 'origin');
    await win.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(notice(win)).toHaveCount(0);
    await pushButton(win).click();
    await expect(problem(win)).toContainText('not connected to an online copy');
  });

  test('a project in a subfolder, with a conflict outside it', async ({ shared }) => {
    const { win } = shared;
    const { mine } = await conflict(
      shared, 'Subfolder', { 'shared.txt': 'theirs\n' }, { 'shared.txt': 'mine\n' }, { sub: 'novel' });
    const outside = conflictDialog(win).getByRole('group', { name: 'shared.txt' });
    await expect(outside).toContainText('Outside this project');
    await expect(outside.getByLabel('Combine in the Editor')).toHaveCount(0);
    await conflictDialog(win).getByRole('button', { name: 'Use theirs' }).click();
    await continueButton(win).click();
    await expect(conflictDialog(win)).toHaveCount(0);
    expect(await read(mine, 'shared.txt')).toBe('theirs\n');
    expect(await read(mine, `novel/${A}`)).toContain('Their A');
    expect(out(mine, 'status', '--porcelain')).toBe('');
  });

  test('a revert that conflicts is undone and explained', async ({ shared }) => {
    const { win } = shared;
    const { mine } = await setUp(shared.tmp, 'Revert');
    await commit(mine, { [A]: page('A', 'Second A') }, 'Second');
    await commit(mine, { [A]: page('A', 'Third A') }, 'Third');
    const head = out(mine, 'rev-parse', 'HEAD');
    await openVersionControl(win, mine);
    await win.getByTitle('Revert this commit').nth(1).click();
    await expect(win.getByText(/Later versions changed the same text/)).toBeVisible();
    expect(existsSync(path.join(mine, '.git', 'REVERT_HEAD'))).toBe(false);
    expectUntouched({ mine, head });
  });

  test('automatic pull and push together: a conflict is announced on any page, once', async ({ shared }) => {
    const { mine, other, remote } = await setUp(shared.tmp, 'Automatic');
    let { win } = shared;
    const notification = () => win.getByRole('alert').filter({ hasText: 'You and someone else changed the same parts' });
    await openProject(win, mine, 1500); // registered already when it is opened again below
    const automatic = (collaboration) => win.evaluate(async (c) => window.electronAPI.setPreferences({
      ...(await window.electronAPI.getPreferences()), collaboration: c,
    }), collaboration);
    const every = { enabled: true, interval: 1, unit: 'seconds' };
    await automatic({ autoPull: every, autoPush: every });
    try {
      await openProject(win, mine, 1500);
      await commit(other, { [A]: page('A', 'Second A') }, 'Second', { push: true });
      await expect.poll(() => read(mine, A)).toContain('Second A');

      git(mine, 'config', 'remote.origin.pushurl', path.join(shared.tmp, 'nowhere')); // so "mine" isn't pushed first
      await commit(mine, { [A]: page('A', 'My A') }, 'Mine');
      const head = out(mine, 'rev-parse', 'HEAD');
      await commit(other, { [A]: page('A', 'Their A') }, 'Theirs', { push: true });
      git(mine, 'config', '--unset', 'remote.origin.pushurl');

      await win.getByRole('link', { name: 'Tasks', exact: true }).first().click();
      await expect(notification()).toContainText(A);
      await win.waitForTimeout(3000); // several more intervals
      await expect(notification()).toHaveCount(1);
      await expect(win.getByRole('alert').filter({ hasText: 'Automatic push' })).toHaveCount(0);
      expectUntouched({ mine, head });

      await test.step('Closing it does not bring it back at the next interval', async () => {
        await notification().getByRole('button', { name: 'Close' }).click();
        await expect(notification()).toHaveCount(0);
        await win.waitForTimeout(3000);
        await expect(notification()).toHaveCount(0);
      });

      await test.step('The Editor offers to resolve it; then both timers carry on', async () => {
        await openInEditor(win, mine, A);
        await banner(win).getByRole('button', { name: 'Resolve Now' }).click();
        await choose(win, A, 'Combine in the Editor');
        await continueButton(win).click();
        await expect(mergeNotice(win)).toBeVisible();
        await win.waitForTimeout(3000);
        expect(isMerging(mine)).toBe(true); // the timers leave it alone
      });

      await test.step('An unfinished merge is mentioned after a restart', async () => {
        await closeApp(shared.app);
        Object.assign(shared, await launchApp(shared));
        win = shared.win;
        await openProject(win, mine, 1500);
        const reminder = win.getByRole('alert').filter({ hasText: "haven't finished combining" });
        await reminder.getByRole('button', { name: 'Open Version Control' }).click();
        await mergeNotice(win).getByRole('button', { name: 'Open in Editor' }).click();
        const panel = win.getByRole('region', { name: 'Combine changes' });
        await panel.getByRole('button', { name: 'Keep both' }).click();
        await panel.getByRole('button', { name: 'Save and Go to Version Control' }).click();
        await mergeNotice(win).getByRole('button', { name: 'Finish' }).click();
        await expect.poll(() => out(remote, 'show', `main:${A}`)).toContain('My A\nTheir A');
      });
    } finally {
      await automatic({});
      await openProject(win, mine, 1500); // stops the timers
    }
  });

  test('the notification button goes straight to the choices', async ({ shared }) => {
    const { win } = shared;
    const { mine, other } = await setUp(shared.tmp, 'Button');
    await commit(other, { [A]: page('A', 'Their A') }, 'Theirs', { push: true });
    await commit(mine, { [A]: page('A', 'My A') }, 'Mine');
    const automatic = (collaboration) => win.evaluate(async (c) => window.electronAPI.setPreferences({
      ...(await window.electronAPI.getPreferences()), collaboration: c,
    }), collaboration);
    await automatic({ autoPull: { enabled: true, interval: 1, unit: 'seconds' } });
    try {
      await openProject(win, mine, 1500);
      await win.getByRole('button', { name: 'Resolve Now' }).click();
      await choose(win, A, 'Use theirs');
      await continueButton(win).click();
      await expect(conflictDialog(win)).toHaveCount(0);
      expect(await read(mine, A)).toContain('Their A');
      await expect(win.getByRole('button', { name: 'Resolve Now' })).toHaveCount(0);
    } finally {
      await automatic({});
      await openProject(win, mine, 1500);
    }
  });

  test('the Editor and Viewer say when the open file has newer changes or a conflict', async ({ shared }) => {
    const { win } = shared;
    const { mine, other } = await setUp(shared.tmp, 'Banners');
    await commit(other, { [A]: page('A', 'Their A'), [B]: page('B', 'Their B') }, 'Theirs', { push: true });
    await commit(mine, { [A]: page('A', 'My A'), 'nodes/C.md': page('C', 'My C') }, 'Mine');
    const head = out(mine, 'rev-parse', 'HEAD');
    await openProject(win, mine, 1500);

    // The Editor asks the online copy itself; Version Control was never opened
    await openInEditor(win, mine, B);
    await expect(banner(win)).toContainText('Someone else changed this file');
    await openInEditor(win, mine, A);
    await expect(banner(win)).toContainText('changed the same parts of this file');
    await openInEditor(win, mine, 'nodes/C.md');
    await expect(banner(win)).toHaveCount(0);

    await openInViewer(win, B);
    await expect(banner(win)).toContainText('Someone else changed this file');
    await openInViewer(win, A);
    await expect(banner(win)).toContainText('changed the same parts of this file');
    expectUntouched({ mine, head });

    await banner(win).getByRole('button', { name: 'Resolve Now' }).click();
    await choose(win, A, 'Combine in the Editor');
    await continueButton(win).click();
    await expect(mergeNotice(win)).toBeVisible();
    await openInViewer(win, A);
    await expect(banner(win)).toContainText('two versions to combine');
    await openInViewer(win, B);
    await expect(win.getByTestId('viewer-title')).toHaveText('B');
    await expect(banner(win)).toHaveCount(0); // already pulled
    await openInViewer(win, A);
    await banner(win).getByRole('button', { name: 'Open in Editor' }).click();
    await expect(win.getByRole('region', { name: 'Combine changes' })).toBeVisible();
  });
});
