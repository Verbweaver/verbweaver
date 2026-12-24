/**
 * Tabs, end to end: tabs remember where you were (Help page #163, Settings sub-page), an Editor tab
 * with no file can be switched to (#164), a second tab of the same view stays active, closing a tab
 * shows the tab that takes its place, and one file never gets two tabs. Each test gets its own app
 * and project.
 */
import { test as base, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildDesktop, ensureFrontend, launchApp, closeApp, createProject, openProject, stopFrontend, sleep,
} from '../../scripts/lib/electron-app.mjs';
import { checkFilesButtonsStay, checkFolderClicks, DEEP_FOLDERS, folderArrow, folderName } from './files-list.mjs';

const test = base.extend({
  tabs: async ({}, use) => {
    if (!process.env.E2E_SKIP_BUILD) buildDesktop();
    const frontend = await ensureFrontend({ preview: Boolean(process.env.E2E_PREVIEW) });
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vw-e2e-tabs-'));
    const profileDir = path.join(tmp, 'profile');
    let { app, win } = await launchApp({ profileDir });
    const projectPath = path.join(tmp, 'Tabs Project');
    await createProject(win, { name: 'Tabs Project', description: 'Tab tests' }, projectPath);
    await fs.mkdir(path.join(projectPath, 'nodes'), { recursive: true });
    for (const [file, id, title] of [['alpha.md', 'page-alpha', 'Alpha'], ['beta.md', 'page-beta', 'Beta']]) {
      await fs.writeFile(
        path.join(projectPath, 'nodes', file),
        `---\nid: ${id}\ntitle: ${title}\ntype: node\nlinks: []\n---\n\n# ${title}\n\n${title} page text.\n`
      );
    }
    const relaunch = async () => {
      await closeApp(app);
      ({ app, win } = await launchApp({ profileDir }));
      return win;
    };
    try {
      await use({ app, win, tmp, projectPath, relaunch });
    } finally {
      await closeApp(app);
      await stopFrontend(frontend);
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  },
});

const openNav = (win, name) => win.getByRole('link', { name, exact: true }).first().click();
const tab = (win, title) => win.getByRole('tab', { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) });
/** Click a tab on its title (the centre of a short tab can be its close button). */
const clickTab = (win, title) => tab(win, title).locator('span').first().click();
const selectedTab = (win) => win.locator('[role="tab"][aria-selected="true"]');
const editorText = (win) => win.locator('.monaco-editor .view-lines').first();

/** Open a file from the Editor's file tree (the pages live in nodes/). */
async function openFromTree(win, fileName) {
  const file = win.getByText(fileName, { exact: true }).first();
  if (!(await file.isVisible().catch(() => false))) {
    await folderArrow(win, 'nodes').click();
  }
  await file.click();
}

test.describe('Tabs', () => {
  test('the Help tab keeps the page you picked and is named after it (#163)', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await openProject(win, projectPath);
    await openNav(win, 'Help');
    await win.getByRole('button', { name: 'Graph View', exact: true }).click();
    await expect(tab(win, 'Help - Graph View')).toHaveAttribute('aria-selected', 'true');
    await expect(win.locator('#help-doc-container h1').first()).toHaveText('Graph View');

    await openNav(win, 'Dashboard');
    await clickTab(win, 'Help - Graph View');
    await expect(win.locator('#help-doc-container h1').first()).toHaveText('Graph View');

    // The sidebar's Help link also returns to it
    await openNav(win, 'Dashboard');
    await openNav(win, 'Help');
    await expect(win.locator('#help-doc-container h1').first()).toHaveText('Graph View');
  });

  test('the Help tab keeps how far down the page you scrolled', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await openProject(win, projectPath);
    await openNav(win, 'Help');
    await win.getByRole('button', { name: 'Graph View', exact: true }).click();
    await expect(win.locator('#help-doc-container h1').first()).toHaveText('Graph View');
    const container = win.locator('#help-doc-container');
    const scrollTop = () => container.evaluate((el) => el.scrollTop);
    await container.hover();
    await win.mouse.wheel(0, 1500);
    await expect.poll(scrollTop).toBeGreaterThan(1000);
    const place = await scrollTop();
    await sleep(500); // the place is saved shortly after scrolling stops

    await openNav(win, 'Dashboard');
    await clickTab(win, 'Help - Graph View');
    await expect(win.locator('#help-doc-container h1').first()).toHaveText('Graph View');
    await expect.poll(scrollTop).toBe(place);

    // Another page opens at the top, and coming back to it doesn't use the old page's place
    await win.getByRole('button', { name: 'Editor', exact: true }).first().click();
    await expect(tab(win, 'Help - Editor')).toHaveCount(1);
    await expect.poll(scrollTop).toBe(0);
    await openNav(win, 'Dashboard');
    await clickTab(win, 'Help - Editor');
    await sleep(500);
    expect(await scrollTop()).toBe(0);
  });

  test('the Help sidebar lists sub-headings under each section (#191)', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await openProject(win, projectPath);
    await openNav(win, 'Help');
    await win.getByRole('button', { name: 'Graph View', exact: true }).click();
    await expect(win.locator('#help-doc-container h1').first()).toHaveText('Graph View');
    const sections = win.getByRole('navigation', { name: 'Sections of Graph View' });

    // Sub-headings start hidden behind a toggle
    const toggle = sections.getByRole('button', { name: 'Show sub-sections of Mind Map' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(sections.getByRole('button', { name: 'Moving around', exact: true })).toHaveCount(0);

    // Opening one shows its sub-headings, and clicking one goes to it
    await toggle.click();
    const subs = sections.getByRole('group', { name: 'Sub-sections of Mind Map' });
    await subs.getByRole('button', { name: 'Moving around', exact: true }).click();
    const container = win.locator('#help-doc-container');
    await expect.poll(() => container.evaluate((el) => {
      const h = el.querySelector('#moving-around');
      return h ? Math.abs(h.getBoundingClientRect().top - el.getBoundingClientRect().top) : Infinity;
    })).toBeLessThan(80);

    // It can be closed again
    await sections.getByRole('button', { name: 'Hide sub-sections of Mind Map' }).click();
    await expect(subs).toHaveCount(0);

    // A heading inside a code block isn't listed (Editor's tabbed-tables example)
    await win.getByRole('button', { name: 'Editor', exact: true }).first().click();
    const editorSections = win.getByRole('navigation', { name: 'Sections of Editor' });
    await editorSections.getByRole('button', { name: 'Show sub-sections of Formatting your writing' }).click();
    const formatting = editorSections.getByRole('group', { name: 'Sub-sections of Formatting your writing' });
    await expect(formatting.getByRole('button', { name: 'Hidden notes', exact: true })).toBeVisible();
    await expect(editorSections.getByRole('button', { name: 'Characters', exact: true })).toHaveCount(0);
  });

  test('the Help sidebar highlights the section you have scrolled to', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await openProject(win, projectPath);
    await openNav(win, 'Help');
    await win.getByRole('button', { name: 'Graph View', exact: true }).click();
    await expect(win.locator('#help-doc-container h1').first()).toHaveText('Graph View');
    const sections = win.getByRole('navigation', { name: 'Sections of Graph View' });
    const current = sections.locator('[aria-current="location"]');
    // Scroll the page itself (not through the sidebar or the URL)
    const scrollTo = (id) => win.locator(`#help-doc-container #${id}`).evaluate((h) => h.scrollIntoView({ block: 'start' }));

    // At the top of the page, before any section, nothing is highlighted
    await expect(current).toHaveCount(0);

    await scrollTo('outline');
    await expect(current).toHaveText('Outline');
    await scrollTo('group');
    await expect(current).toHaveText('Group');

    // A sub-section lights up when its section is open, else its section does
    await scrollTo('arranging-cards');
    await expect(current).toHaveText('Mind Map');
    await sections.getByRole('button', { name: 'Show sub-sections of Mind Map' }).click();
    await expect(current).toHaveText('Arranging cards');
  });

  test('an Editor tab with no file can be switched to (#164)', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    // Opening a project seeds README.md, so remove it afterwards
    await openProject(win, projectPath);
    await fs.rm(path.join(projectPath, 'README.md'), { force: true });

    // No README: the Editor link opens an empty Editor tab
    await openNav(win, 'Editor');
    await expect(tab(win, 'Editor')).toHaveAttribute('aria-selected', 'true');
    await expect(win.getByText('No File Open')).toBeVisible();

    // A file opened from an empty Editor tab takes that tab over
    await openFromTree(win, 'alpha.md');
    await expect(tab(win, 'alpha.md')).toHaveAttribute('aria-selected', 'true');
    await expect(tab(win, 'Editor')).toHaveCount(0);
    await expect(editorText(win)).toContainText('Alpha page text.');

    // A second, empty Editor tab, then back and forth between the two
    await openNav(win, 'Editor');
    await expect(tab(win, 'Editor')).toHaveAttribute('aria-selected', 'true');
    await expect(win.getByText('No File Open')).toBeVisible();
    await clickTab(win, 'alpha.md');
    await expect(tab(win, 'alpha.md')).toHaveAttribute('aria-selected', 'true');
    await expect(editorText(win)).toContainText('Alpha page text.');
    await clickTab(win, 'Editor');
    await expect(tab(win, 'Editor')).toHaveAttribute('aria-selected', 'true');
    await expect(win.getByText('No File Open')).toBeVisible();
  });

  test('the Editor link opens README in its own tab', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await openProject(win, projectPath);
    await fs.writeFile(path.join(projectPath, 'README.md'), '# Tabs Project\n\nReadme text.\n');
    await openNav(win, 'Editor');
    await expect(tab(win, 'README.md')).toHaveAttribute('aria-selected', 'true');
    await expect(editorText(win)).toContainText('Readme text.');
    await expect(tab(win, 'Editor')).toHaveCount(0);

    await openFromTree(win, 'alpha.md');
    await expect(tab(win, 'alpha.md')).toHaveAttribute('aria-selected', 'true');
    await expect(editorText(win)).toContainText('Alpha page text.');
    await clickTab(win, 'README.md');
    await expect(editorText(win)).toContainText('Readme text.');

    // Going back to the Editor link switches to the README tab rather than adding an empty one
    await openNav(win, 'Dashboard');
    await openNav(win, 'Editor');
    await expect(tab(win, 'README.md')).toHaveAttribute('aria-selected', 'true');
    await expect(win.locator('[role="tab"]')).toHaveCount(3);
  });

  test('an Editor tab puts the cursor back where it was (#169)', async ({ tabs }) => {
    const { win, projectPath, tmp } = tabs;
    const other = path.join(tmp, 'Other Project');
    await createProject(win, { name: 'Other Project' }, other);
    await openProject(win, projectPath);
    await openNav(win, 'Editor');
    const line = (text) => win.locator('.monaco-editor .view-line').filter({ hasText: text }).first();
    /** Put the cursor at the end of a line, then wait for the place to be saved. */
    const placeAtEnd = async (text) => {
      await line(text).click();
      await win.keyboard.press('End');
      await sleep(600);
    };
    /** Type straight away (the editor must have focus, cursor showing) and check where it landed. */
    const typeAndExpect = async (typed, expected) => {
      await expect(win.locator('.monaco-editor.focused')).toHaveCount(1);
      await win.keyboard.type(typed);
      await expect(editorText(win)).toContainText(expected);
      await sleep(600);
    };

    // A file with unsaved changes: the cursor is after the text you typed
    await openFromTree(win, 'alpha.md');
    await expect(editorText(win)).toContainText('Alpha page text.');
    await placeAtEnd('Alpha page text.');
    await typeAndExpect('A1', 'Alpha page text.A1');

    // A saved file, with the cursor on another line than in alpha.md
    await openFromTree(win, 'beta.md');
    await expect(editorText(win)).toContainText('Beta page text.');
    await placeAtEnd('# Beta');

    await clickTab(win, 'alpha.md');
    await expect(editorText(win)).toContainText('Alpha page text.A1');
    await typeAndExpect('A2', 'Alpha page text.A1A2');

    await clickTab(win, 'beta.md');
    await expect(editorText(win)).toContainText('Beta page text.');
    await typeAndExpect('B1', '# BetaB1');

    // Via another view
    await openNav(win, 'Dashboard');
    await clickTab(win, 'alpha.md');
    await expect(editorText(win)).toContainText('Alpha page text.A1A2');
    await typeAndExpect('A3', 'Alpha page text.A1A2A3');

    // After Preview
    await win.getByTitle('Toggle preview').click();
    await expect(win.locator('.monaco-editor')).toHaveCount(0);
    await win.getByTitle('Toggle preview').click();
    await expect(editorText(win)).toContainText('Alpha page text.A1A2A3');
    await typeAndExpect('A4', 'Alpha page text.A1A2A3A4');

    // Tabs are saved with the project, so the place is kept when you come back to it
    await win.keyboard.press('Control+s');
    await sleep(600);
    await openProject(win, other);
    await openProject(win, projectPath);
    await clickTab(win, 'alpha.md');
    await expect(editorText(win)).toContainText('Alpha page text.A1A2A3A4');
    await typeAndExpect('A5', 'Alpha page text.A1A2A3A4A5');
  });

  test('Task On/Off right after saving keeps the saved text (#182)', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await openProject(win, projectPath);
    await openNav(win, 'Editor');
    await openFromTree(win, 'beta.md');
    await expect(editorText(win)).toContainText('Beta page text.');
    await win.locator('.monaco-editor .view-line').filter({ hasText: 'Beta page text.' }).first().click();
    await win.keyboard.press('End');
    await win.keyboard.type(' Saved words.');
    await win.keyboard.press('Control+s');
    // Straight away, before the folder watcher has reloaded the pages
    const toggle = win.getByRole('button', { name: /^Task (On|Off)$/ });
    await expect(toggle).toBeEnabled();
    await toggle.click();
    const file = path.join(projectPath, 'nodes', 'beta.md');
    await expect.poll(async () => (await fs.readFile(file, 'utf8')).includes('tracked:'), { timeout: 10_000 }).toBe(true);
    expect(await fs.readFile(file, 'utf8')).toContain('Beta page text. Saved words.');
    await expect(editorText(win)).toContainText('Beta page text. Saved words.');
  });

  test('saving keeps open folders in the file list filled (#182)', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await fs.mkdir(path.join(projectPath, 'nodes', 'Deep'), { recursive: true });
    await fs.writeFile(path.join(projectPath, 'nodes', 'Deep', 'inner.md'), '---\nid: page-inner\ntitle: Inner\n---\n\nInner text.\n');
    await openProject(win, projectPath);
    await openNav(win, 'Editor');
    await openFromTree(win, 'alpha.md');
    await folderArrow(win, 'Deep').click();
    const inner = win.getByText('inner.md', { exact: true });
    await expect(inner).toBeVisible();

    await win.locator('.monaco-editor .view-line').filter({ hasText: 'Alpha page text.' }).first().click();
    await win.keyboard.press('End');
    await win.keyboard.type(' More.');
    await win.keyboard.press('Control+s');
    // The live refresh after the save must not empty the open folders, even briefly
    const missing = await win.evaluate(async () => {
      let gaps = 0;
      for (let i = 0; i < 60; i += 1) {
        const shown = [...document.querySelectorAll('*')].some((el) => el.childElementCount === 0 && el.textContent === 'inner.md');
        if (!shown) gaps += 1;
        await new Promise((r) => setTimeout(r, 50));
      }
      return gaps;
    });
    expect(missing).toBe(0);
    await expect(inner).toBeVisible();
  });

  test('the Editor file list buttons stay in place as folders are opened (#231)', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await fs.mkdir(path.join(projectPath, 'nodes', ...DEEP_FOLDERS), { recursive: true });
    await openProject(win, projectPath);
    await fs.rm(path.join(projectPath, 'README.md'), { force: true });
    const list = win.getByTestId('files-list');
    const closeFolders = async () => {
      for (const name of [...DEEP_FOLDERS].reverse()) await folderArrow(win, name).click();
      await folderName(win, 'nodes').click();
    };

    // With no file open
    await openNav(win, 'Editor');
    await expect(win.getByText('No File Open')).toBeVisible();
    await folderArrow(win, 'nodes').click();
    const width = (await list.boundingBox()).width;
    await checkFilesButtonsStay(win, 8);
    expect((await list.boundingBox()).width).toBe(width);
    await closeFolders();

    // With a file open
    await list.getByRole('button', { name: 'alpha.md', exact: true }).click();
    await expect(editorText(win)).toContainText('Alpha page text.');
    await checkFilesButtonsStay(win, 8);
    await closeFolders();

    // With the list as narrow as it goes
    const before = await list.boundingBox();
    await win.mouse.move(before.x + before.width + 2, before.y + 300);
    await win.mouse.down();
    await win.mouse.move(before.x + 20, before.y + 300, { steps: 5 });
    await win.mouse.up();
    await expect.poll(async () => (await list.boundingBox()).width).toBeLessThan(before.width - 20);
    await checkFilesButtonsStay(win, 8);
  });

  test('in the Editor file list, a folder\'s name selects it and its arrow opens it (#248)', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await openProject(win, projectPath);
    await fs.rm(path.join(projectPath, 'README.md'), { force: true });
    await openNav(win, 'Editor');
    await expect(win.getByText('No File Open')).toBeVisible();
    await checkFolderClicks(win, 'alpha.md');
  });

  test('the Editor file list keeps open folders across tabs and a restart (#232)', async ({ tabs }) => {
    const { win, projectPath, relaunch } = tabs;
    await fs.mkdir(path.join(projectPath, 'nodes', 'Deep'), { recursive: true });
    await fs.writeFile(path.join(projectPath, 'nodes', 'Deep', 'inner.md'), '---\nid: page-inner\ntitle: Inner\n---\n\nInner text.\n');
    await openProject(win, projectPath);
    await fs.rm(path.join(projectPath, 'README.md'), { force: true });
    // Entries in the file list are buttons named after the file or folder
    const entry = (w, name) => w.getByRole('button', { name, exact: true });
    const inner = (w) => entry(w, 'inner.md');

    // In an empty Editor tab, open nodes/Deep, then open a page from it: the folders stay open
    await openNav(win, 'Editor');
    await expect(win.getByText('No File Open')).toBeVisible();
    await folderArrow(win, 'nodes').click();
    await folderArrow(win, 'Deep').click();
    await expect(inner(win)).toBeVisible();
    await win.getByText('alpha.md', { exact: true }).first().click();
    await expect(editorText(win)).toContainText('Alpha page text.');
    await expect(inner(win)).toBeVisible();

    // Leaving the Editor and coming back keeps them open
    await openNav(win, 'Dashboard');
    await clickTab(win, 'alpha.md');
    await expect(editorText(win)).toContainText('Alpha page text.');
    await expect(inner(win)).toBeVisible();

    // A page opened in a new Editor tab shows the same open folders
    await openNav(win, 'Dashboard');
    await openNav(win, 'Editor');
    await inner(win).click();
    await expect(tab(win, 'inner.md')).toHaveAttribute('aria-selected', 'true');
    await expect(entry(win, 'beta.md')).toBeVisible();
    await expect(inner(win)).toBeVisible();

    // Closing a folder is remembered too, and all of it after a restart
    await folderArrow(win, 'Deep').click();
    await expect(inner(win)).toHaveCount(0);
    await win.waitForTimeout(500);
    const win2 = await relaunch();
    await openProject(win2, projectPath);
    await expect(tab(win2, 'inner.md')).toHaveAttribute('aria-selected', 'true');
    await expect(entry(win2, 'beta.md')).toBeVisible();
    await expect(entry(win2, 'Deep')).toBeVisible();
    await expect(inner(win2)).toHaveCount(0);
  });

  test('the Settings tab keeps its sub-page', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await openProject(win, projectPath);
    await openNav(win, 'Settings');
    await openNav(win, 'Appearance');
    await expect.poll(() => win.url()).toContain('#/settings/appearance');
    await openNav(win, 'Dashboard');
    await clickTab(win, 'Settings');
    await expect.poll(() => win.url()).toContain('#/settings/appearance');
  });

  test('two Graph tabs each stay active and keep their own sub-view', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await openProject(win, projectPath);
    await win.getByRole('button', { name: 'New tab' }).click();
    await expect(tab(win, 'Graph - Mind Map')).toHaveAttribute('aria-selected', 'true');
    await win.getByRole('button', { name: 'Outline', exact: true }).first().click();
    await expect(tab(win, 'Graph - Outline')).toHaveAttribute('aria-selected', 'true');

    await win.getByRole('button', { name: 'New tab' }).click();
    await expect(tab(win, 'Graph - Mind Map')).toHaveAttribute('aria-selected', 'true');
    await sleep(1000);
    // Still the new tab, and the first one still shows the Outline
    await expect(tab(win, 'Graph - Mind Map')).toHaveAttribute('aria-selected', 'true');
    await expect(tab(win, 'Graph - Outline')).toHaveCount(1);

    await clickTab(win, 'Graph - Outline');
    await expect(tab(win, 'Graph - Outline')).toHaveAttribute('aria-selected', 'true');
    await expect(win.locator('.react-flow')).toHaveCount(0);
    await clickTab(win, 'Graph - Mind Map');
    await expect(tab(win, 'Graph - Mind Map')).toHaveAttribute('aria-selected', 'true');
    await expect(win.locator('.react-flow').first()).toBeVisible();
    await expect(tab(win, 'Graph - Outline')).toHaveCount(1);

    // A view shortcut from another tab doesn't rename that tab
    await openNav(win, 'Dashboard');
    await expect(tab(win, 'Dashboard')).toHaveCount(1);
  });

  test('closing the active tab shows the tab that takes its place', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await openProject(win, projectPath);
    await openNav(win, 'Tasks');
    await openNav(win, 'Settings');
    await clickTab(win, 'Tasks');
    await expect.poll(() => win.url()).toContain('#/tasks');
    await win.getByRole('button', { name: 'Close Tasks' }).click();
    await expect(selectedTab(win)).toHaveAttribute('title', 'Settings');
    await expect.poll(() => win.url()).toContain('#/settings');
  });

  test('tabs can be used from the keyboard', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await openProject(win, projectPath);
    await openNav(win, 'Settings');
    await tab(win, 'Settings').focus();
    await win.keyboard.press('ArrowLeft');
    await win.keyboard.press('Enter');
    await expect(tab(win, 'Dashboard')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => win.url()).toContain('#/dashboard');
  });

  test('a page opened from the Graph and from the file tree shares one tab', async ({ tabs }) => {
    const { win, projectPath } = tabs;
    await openProject(win, projectPath);
    await openNav(win, 'Editor');
    await openFromTree(win, 'alpha.md');
    await expect(tab(win, 'alpha.md')).toHaveAttribute('aria-selected', 'true');

    await openNav(win, 'Graph');
    const node = win.locator('.react-flow__node[data-id="nodes/alpha.md"]');
    await node.waitFor({ timeout: 30_000 });
    await node.click({ button: 'right' });
    await win.locator('.vw-node-context-menu').getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(selectedTab(win)).toHaveAttribute('title', 'alpha.md');
    await expect(tab(win, 'alpha.md')).toHaveCount(1);
  });

  test('switching projects shows the restored active tab', async ({ tabs }) => {
    const { win, projectPath, tmp } = tabs;
    const other = path.join(tmp, 'Other Project');
    await createProject(win, { name: 'Other Project' }, other);
    await openProject(win, projectPath);
    await openNav(win, 'Settings');
    await tab(win, 'Dashboard').getByRole('button', { name: /^Close/ }).click();
    await expect(tab(win, 'Settings')).toHaveAttribute('aria-selected', 'true');

    await openProject(win, other);
    await openProject(win, projectPath);
    await expect(tab(win, 'Settings')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => win.url()).toContain('#/settings');
  });
});
