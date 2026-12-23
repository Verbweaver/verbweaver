/**
 * Making files and templates in the Editor, end to end (#236, #237). The tests share one app and
 * project, and run in order.
 */
import { test as base, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildDesktop, ensureFrontend, launchApp, closeApp, createProject, openProject, stopFrontend,
} from '../../scripts/lib/electron-app.mjs';
import { chooseFormat, compile, loadConfiguration, openCompiler, templateSelect } from '../../scripts/compiler-stress/stress.mjs';

const PAGE = `---
id: page-hero
title: Hero
type: node
chapter: 7
links: [page-other]
position: {x: 1, y: 2}
task: {status: done, priority: high, assignee: sam, files: [{id: f1, name: a.png}]}
---

# Hero

Brave and tired.
`;

const test = base.extend({
  tpl: [async ({}, use) => {
    if (!process.env.E2E_SKIP_BUILD) buildDesktop();
    const frontend = await ensureFrontend({ preview: Boolean(process.env.E2E_PREVIEW) });
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vw-e2e-templates-'));
    const profileDir = path.join(tmp, 'profile');
    const state = { tmp, projectPath: path.join(tmp, 'Templates Project') };
    Object.assign(state, await launchApp({ profileDir }));
    await createProject(state.win, { name: 'Templates Project' }, state.projectPath);
    await fs.mkdir(path.join(state.projectPath, 'nodes', 'part'), { recursive: true });
    await fs.mkdir(path.join(state.projectPath, 'docs'), { recursive: true });
    await fs.writeFile(path.join(state.projectPath, 'docs', 'about.md'), 'About\n');
    await fs.writeFile(path.join(state.projectPath, 'nodes', 'hero.md'), PAGE);
    await openProject(state.win, state.projectPath);
    state.relaunch = async () => {
      await closeApp(state.app);
      Object.assign(state, await launchApp({ profileDir }));
    };
    try {
      await use(state);
    } finally {
      await closeApp(state.app);
      await stopFrontend(frontend);
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }, { scope: 'worker', timeout: 5 * 60_000 }],
});

const read = (t, rel) => fs.readFile(path.join(t.projectPath, rel), 'utf8');
const exists = (t, rel) => fs.access(path.join(t.projectPath, rel)).then(() => true, () => false);
const list = (win) => win.getByTestId('files-list');
const openEditor = (win) => win.getByRole('link', { name: 'Editor', exact: true }).first().click();
const plus = (win) => list(win).getByTitle(/^Create (node|template|blank file) in /);
const tab = (win) => win.locator('[role="tab"][aria-selected="true"]');
const window_ = (win) => win.getByRole('dialog', { name: 'Create Template' });

/** Select a folder by its path, opening the folders above it. */
async function selectFolder(win, folder) {
  const names = folder.split('/');
  // Inside another folder, take the last match: templates/nodes comes after the project's own nodes
  const button = (depth) => {
    const found = list(win).getByRole('button', { name: names[depth], exact: true });
    return depth > 0 ? found.last() : found.first();
  };
  const at = (depth) => plus(win).and(win.getByTitle(new RegExp(` in ${names.slice(0, depth + 1).join('/')}$`)));
  for (let depth = 0; depth < names.length; depth += 1) {
    await button(depth).click();
    await expect(at(depth)).toBeVisible();
    // The click closed an open folder: open it again to reach the next one
    if (depth < names.length - 1 && !(await win.evaluate((p) => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('verbweaver_editor_open_folders'));
      return JSON.parse(localStorage.getItem(key) || '[]').includes(p);
    }, names.slice(0, depth + 1).join('/')))) await button(depth).click();
  }
}

/** Open the Compiler template made in an earlier test, from its tab or, without one, from the Files list. */
async function openManuscript(win) {
  const open = win.getByRole('tab', { name: /^Manuscript\.md/ });
  if (await open.count()) { await open.locator('span').first().click(); return; }
  await openEditor(win);
  await selectFolder(win, 'templates/compiler/pdf');
  await list(win).getByRole('button', { name: 'Manuscript.md', exact: true }).click();
}

test.describe.configure({ mode: 'serial' });

test.describe('Files and templates', () => {
  test('+ creates what belongs in the selected folder (#236)', async ({ tpl }) => {
    const { win } = tpl;
    await openEditor(win);

    // Nothing selected: a page in nodes/
    await expect(plus(win)).toHaveAttribute('title', 'Create node in nodes');
    await plus(win).click();
    await win.getByRole('heading', { name: 'Basic', exact: true }).click();
    await win.locator('#node-name').fill('First Page');
    await win.getByRole('button', { name: 'Create Node', exact: true }).click();
    await expect(tab(win)).toContainText('first-page.md');
    expect(await read(tpl, 'nodes/first-page.md')).toContain('title: First Page');

    // A folder in nodes/
    await selectFolder(win, 'nodes/part');
    await expect(plus(win)).toHaveAttribute('title', 'Create node in nodes/part');
    await plus(win).click();
    await win.getByRole('heading', { name: 'Basic', exact: true }).click();
    await win.locator('#node-name').fill('Second Page');
    await win.getByRole('button', { name: 'Create Node', exact: true }).click();
    await expect(tab(win)).toContainText('second-page.md');
    expect(await exists(tpl, 'nodes/part/second-page.md')).toBe(true);

    // Anywhere else: a blank file
    await selectFolder(win, 'docs');
    await expect(plus(win)).toHaveAttribute('title', 'Create blank file in docs');
    await plus(win).click();
    await win.getByLabel('File name').fill('ideas');
    await win.getByRole('button', { name: 'Create File' }).click();
    await expect(tab(win)).toContainText('ideas.md');
    expect(await read(tpl, 'docs/ideas.md')).toBe('');

    // A click below the files selects nothing again
    const tree = await win.getByTestId('files-tree').boundingBox();
    await win.mouse.click(tree.x + tree.width / 2, tree.y + tree.height - 10);
    await expect(plus(win)).toHaveAttribute('title', 'Create node in nodes');
  });

  test('+ creates beside the selected file (#236)', async ({ tpl }) => {
    const { win } = tpl;
    const create = async (name) => {
      await plus(win).click();
      await win.getByRole('heading', { name: 'Basic', exact: true }).click();
      await win.locator('#node-name').fill(name);
      await win.getByRole('button', { name: 'Create Node', exact: true }).click();
      await expect(tab(win)).toContainText(`${name}.md`);
    };
    const file = (name) => list(win).getByRole('button', { name, exact: true });
    const inPart = () => expect(plus(win)).toHaveAttribute('title', 'Create node in nodes/part');

    await file('second-page.md').click();
    await inPart();
    await create('beside');
    expect(await exists(tpl, 'nodes/part/beside.md')).toBe(true);

    // Another file, then back by its tab
    await file('hero.md').click();
    await expect(plus(win)).toHaveAttribute('title', 'Create node in nodes');
    await win.getByRole('tab', { name: /^beside\.md/ }).locator('span').first().click();
    await inPart();

    // Leaving the Editor and coming back
    await win.getByRole('link', { name: 'Dashboard', exact: true }).first().click();
    await win.getByRole('tab', { name: /^beside\.md/ }).locator('span').first().click();
    await inPart();
    await create('again');
    expect(await exists(tpl, 'nodes/part/again.md')).toBe(true);
    expect(await exists(tpl, 'nodes/again.md')).toBe(false);

    // A file outside any folder: pages go in nodes/
    await file('README.md').click();
    await expect(plus(win)).toHaveAttribute('title', 'Create node in nodes');
  });

  test('a new file never replaces one that is there (#236)', async ({ tpl }) => {
    const { win } = tpl;
    await openEditor(win);
    await plus(win).click();
    await win.getByRole('heading', { name: 'Blank file', exact: true }).click();
    await win.locator('#node-name').fill('hero');
    await win.getByRole('button', { name: 'Create Node', exact: true }).click();
    await expect(win.getByText('A file with that name already exists')).toBeVisible();
    expect(await read(tpl, 'nodes/hero.md')).toBe(PAGE);

    await selectFolder(win, 'docs');
    await plus(win).click();
    await win.getByLabel('File name').fill('about.md');
    await win.getByRole('button', { name: 'Create File' }).click();
    await expect(win.getByRole('dialog', { name: 'New blank file' }).getByRole('alert')).toHaveText('A file with that name already exists');
    await win.getByRole('button', { name: 'Cancel' }).click();
    expect(await read(tpl, 'docs/about.md')).toBe('About\n');
  });

  test('+ in templates/nodes makes a Node template there, with default details', async ({ tpl }) => {
    const { win } = tpl;
    await openEditor(win);
    await selectFolder(win, 'templates/nodes');
    await expect(plus(win)).toHaveAttribute('title', 'Create template in templates/nodes');
    await plus(win).click();
    const dlg = window_(win);
    await dlg.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dlg.getByRole('alert')).toHaveText('Enter a name.');
    await dlg.getByLabel('Name', { exact: true }).fill('Character');
    await dlg.getByLabel('Description (optional)').fill('Someone in the story');
    const addDetail = async (name, value, isList) => {
      await dlg.getByTestId('detail-new-name').fill(name);
      if (isList) await dlg.getByTestId('detail-new-is-list').check();
      await dlg.getByTestId('detail-new-value').fill(value);
      await dlg.getByTestId('detail-add').click();
    };
    await addDetail('title', 'x');
    await expect(dlg.getByText('This page already has "title".')).toBeVisible();
    await addDetail('chapter', '1');
    await addDetail('traits', 'brave, tired', true);
    await dlg.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(tab(win)).toContainText('Character.md');
    expect(await read(tpl, 'templates/nodes/Character.md')).toBe(
      '---\ntitle: Character\ntype: node\ndescription: Someone in the story\nchapter: 1\ntraits:\n  - brave\n  - tired\n---\n'
    );
    expect(await exists(tpl, 'nodes/templates')).toBe(false);
    await expect(win.getByTestId('template-guide')).toHaveCount(0);

    // A page made from it has the details
    await selectFolder(win, 'nodes/part');
    await plus(win).click();
    await win.getByRole('heading', { name: 'Character', exact: true }).click();
    await win.locator('#node-name').fill('Mina');
    await win.getByRole('button', { name: 'Create Node', exact: true }).click();
    await expect(tab(win)).toContainText('mina.md');
    const mina = await read(tpl, 'nodes/part/mina.md');
    expect(mina).toContain('title: Mina');
    expect(mina).toContain('chapter: 1');
    expect(mina).toMatch(/traits:\n\s+- brave\n\s+- tired/);
  });

  test('a Node template can start from a template or a page, and be used in new projects', async ({ tpl }) => {
    const { win } = tpl;
    await openEditor(win);
    await list(win).getByTitle('Create template', { exact: true }).click();
    const dlg = window_(win);
    await dlg.getByRole('button', { name: /^Node template/ }).click();
    await dlg.getByLabel('Name', { exact: true }).fill('From Page');
    await dlg.getByLabel('Start from').selectOption('page:nodes/hero.md');
    await expect(dlg.getByTestId('detail-value-chapter')).toHaveValue('7');
    await dlg.getByLabel(/Also use in new projects/).check();
    await dlg.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(tab(win)).toContainText('From Page.md');
    const text = await read(tpl, 'templates/nodes/From Page.md');
    expect(text).toBe(
      '---\ntitle: From Page\ntype: node\nchapter: 7\ntask:\n  status: todo\n  priority: high\n---\n\n# Hero\n\nBrave and tired.\n'
    );
    expect(await read(tpl, 'nodes/hero.md')).toBe(PAGE);

    // The copy for new projects
    const next = path.join(tpl.tmp, 'Next Project');
    await createProject(win, { name: 'Next Project' }, next);
    expect(await fs.readFile(path.join(next, 'templates/nodes/From Page.md'), 'utf8')).toBe(text);
    await openProject(win, tpl.projectPath);
    await openEditor(win);

    // The same name again is refused; another template can be copied
    await list(win).getByTitle('Create template', { exact: true }).click();
    await dlg.getByRole('button', { name: /^Node template/ }).click();
    await dlg.getByLabel('Name', { exact: true }).fill('From Page');
    await dlg.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dlg.getByRole('alert')).toContainText('A file with that name already exists');
    await dlg.getByLabel('Name', { exact: true }).fill('Copy');
    await dlg.getByLabel('Start from').selectOption('template:templates/nodes/Basic.md');
    await dlg.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(tab(win)).toContainText('Copy.md');
    expect(await read(tpl, 'templates/nodes/Copy.md')).toContain('Start your content here.');
  });

  test('a Compiler template is shared by its formats, checked, and exports (#237)', async ({ tpl }) => {
    const { win } = tpl;
    await win.getByRole('link', { name: 'Compiler', exact: true }).first().click();
    await win.getByRole('button', { name: 'Create template', exact: true }).click();
    const dlg = window_(win);
    await dlg.getByLabel('Name', { exact: true }).fill('Manuscript');
    await dlg.getByLabel('HTML').check();
    await dlg.getByLabel('PDF').check();
    await expect(dlg.getByLabel('Start from')).toHaveValue(/simple\.md$/);
    await dlg.getByRole('button', { name: 'Create', exact: true }).click();

    await expect(tab(win)).toContainText('Manuscript.md');
    expect(await read(tpl, 'templates/compiler/html/Manuscript.md')).toBe('{% include_relative ../pdf/Manuscript.md %}\n');
    const main = await read(tpl, 'templates/compiler/pdf/Manuscript.md');
    expect(main).toContain('$for(nodes)$');
    expect(main).not.toContain('include_relative');

    // The guide opens at how to write one, and lists mistakes after a save
    const guide = win.getByTestId('template-guide');
    await expect(guide.getByRole('heading', { name: 'How a template works', exact: true })).toBeInViewport();
    await expect(guide.getByTestId('template-check')).toContainText('No mistakes found.');
    const setText = (text) => win.evaluate((v) => window.monaco.editor.getModels().find((m) => m.getValue().includes('$title$')).setValue(v), text);
    await setText(main.replace('$endfor$', '').replace('$endfor$', ''));
    await expect(guide.getByTestId('template-check')).toContainText('Save to check');
    await win.getByTitle(/^Save/).first().click();
    await expect(guide.getByTestId('template-check')).toContainText('Unclosed for loop');
    await setText(main.replace('$for(nodes)$', 'Printed by Manuscript\n\n$for(nodes)$'));
    await win.getByTitle(/^Save/).first().click();
    await expect(guide.getByTestId('template-check')).toContainText('No mistakes found.');

    // The Compiler offers it for the other format, and uses the shared text
    await openCompiler(win);
    await loadConfiguration(win, tpl.tmp, {
      title: 'Book', author: 'Sam', selectedFormat: 'html', selectedNodes: ['nodes/hero.md'], orderedNodes: ['nodes/hero.md'],
    });
    await chooseFormat(win, 'html');
    await templateSelect(win).selectOption({ label: 'Manuscript' });
    await expect(win.getByRole('button', { name: /Compile and Download/ })).toBeEnabled();
    const { status, body } = await compile(win);
    const html = body.toString('utf8');
    expect(status, html).toBe(200);
    expect(html).toContain('Printed by Manuscript');
    expect(html).toContain('Brave and tired.');
  });

  test('the template guide stays closed once closed, also after a restart', async ({ tpl }) => {
    await openManuscript(tpl.win);
    await tpl.win.getByTitle('Close the template guide').click();
    await expect(tpl.win.getByTestId('template-guide')).toHaveCount(0);
    await tpl.relaunch();
    const { win } = tpl;
    await openProject(win, tpl.projectPath);
    await openManuscript(win);
    await expect(win.getByTitle('Show template guide')).toBeVisible();
    await expect(win.getByTestId('template-guide')).toHaveCount(0);
    await win.getByTitle('Show template guide').click();
    await expect(win.getByTestId('template-guide')).toBeVisible();
    await win.getByTestId('template-guide').getByRole('button', { name: 'Open in Help' }).click();
    await expect(win.locator('#help-doc-container h1').first()).toHaveText('Templates');
  });
});
