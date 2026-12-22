/**
 * Viewer (#189), end to end: read pages as their preview and uploads inline, view-only Details,
 * Links and Attachments, no way to change files, and the hand-over to the Editor and Tasks.
 * Each test gets its own app and project.
 */
import { test as base, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildDesktop, ensureFrontend, launchApp, closeApp, createProject, openProject, stopFrontend,
} from '../../scripts/lib/electron-app.mjs';
import { checkFilesButtonsStay, DEEP_FOLDERS } from './files-list.mjs';

// A 2x2 red PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8AARAwM/xkYAEoGB/kVfE5DAAAAAElFTkSuQmCC',
  'base64'
);
// A one-page PDF
const PDF = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj
trailer << /Root 1 0 R >>
%%EOF
`;

const test = base.extend({
  viewer: async ({}, use) => {
    if (!process.env.E2E_SKIP_BUILD) buildDesktop();
    const frontend = await ensureFrontend({ preview: Boolean(process.env.E2E_PREVIEW) });
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vw-e2e-viewer-'));
    const profileDir = path.join(tmp, 'profile');
    let { app, win } = await launchApp({ profileDir });
    const projectPath = path.join(tmp, 'Viewer Project');
    await createProject(win, { name: 'Viewer Project', description: 'Viewer tests' }, projectPath);
    await fs.mkdir(path.join(projectPath, 'nodes'), { recursive: true });
    await fs.mkdir(path.join(projectPath, 'uploads'), { recursive: true });
    await fs.writeFile(path.join(projectPath, 'nodes', 'start.md'), '---\nid: page-start\ntitle: Start\ntype: node\nlinks: []\n---\n\nStart with [Alpha](alpha.md).\n');
    const picPath = path.join(projectPath, 'uploads', 'pic.png').replace(/\\/g, '/');
    await fs.writeFile(
      path.join(projectPath, 'nodes', 'alpha.md'),
      [
        '---',
        'id: page-alpha',
        'title: Alpha',
        'type: node',
        'links: [page-beta]',
        'chapter: 3',
        'task:',
        '  status: todo',
        '  files:',
        '    - id: file-pic',
        '      name: pic.png',
        '      originalName: pic.png',
        `      path: ${picPath}`,
        '      size: 70',
        '      uploadedAt: "2026-12-01T00:00:00Z"',
        '      uploadedBy: me',
        '      mimeType: image/png',
        '---',
        '',
        '# Alpha',
        '',
        'Alpha page text. Read [Beta](beta.md) next.',
        '',
      ].join('\n')
    );
    await fs.writeFile(
      path.join(projectPath, 'nodes', 'beta.md'),
      '---\nid: page-beta\ntitle: Beta\ntype: node\nlinks: []\ntask:\n  tracked: false\n---\n\n# Beta\n\nBeta page text.\n'
    );
    const paragraphs = Array.from({ length: 120 }, (_, i) => `Paragraph ${i + 1} of the long page.`);
    await fs.writeFile(
      path.join(projectPath, 'nodes', 'long.md'),
      `---\nid: page-long\ntitle: Long\ntype: node\nlinks: []\n---\n\n# Long\n\n${paragraphs.join('\n\n')}\n`
    );
    const filler = (n) => Array.from({ length: n }, (_, i) => `Line ${i + 1}.`).join('\n\n');
    await fs.writeFile(
      path.join(projectPath, 'nodes', 'story.md'),
      [
        '---', 'id: page-story', 'title: Story', 'type: node', 'links: []', '---', '',
        '# Story', '', filler(5), '',
        '## Setting', '', filler(10), '',
        '### The town', '', filler(10), '',
        '### The river', '', filler(10), '',
        '## Characters', '', filler(40), '',
      ].join('\n')
    );
    // Every kind of list, each after a paragraph so that none run together
    await fs.writeFile(
      path.join(projectPath, 'nodes', 'lists.md'),
      [
        '---', 'id: page-lists', 'title: Lists', 'type: node', 'links: []', 'task:', '  status: todo', '---', '',
        'Numbers', '', '1. one', '2. two', '',
        'Small letters', '', 'a) one', 'b) two', '',
        'Capital letters', '', 'A)  one', 'B)  two', '',
        'Small Roman', '', 'iii. three', 'iv. four', '',
        'Capital Roman', '', 'I)  one', 'II)  two', '',
        'Bullets', '', '- one', '    - two', '        - three', '',
        'Tasks', '', '- [ ] to do', '- [x] done', '',
      ].join('\n')
    );
    await fs.writeFile(path.join(projectPath, 'uploads', 'pic.png'), PNG);
    await fs.writeFile(path.join(projectPath, 'uploads', 'doc.pdf'), PDF);
    await fs.writeFile(path.join(projectPath, 'uploads', 'notes.txt'), 'Plain notes text.\n');
    await fs.writeFile(path.join(projectPath, 'uploads', 'data.bin'), Buffer.from([0, 1, 2, 3]));
    try {
      // Close the app and start it again with the same profile, as after a restart
      const relaunch = async () => {
        await closeApp(app);
        ({ app, win } = await launchApp({ profileDir }));
        return win;
      };
      await use({ app, win, tmp, projectPath, relaunch });
    } finally {
      await closeApp(app);
      await stopFrontend(frontend);
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  },
});

const openNav = (win, name) => win.getByRole('link', { name, exact: true }).first().click();
const appTabs = (win) => win.getByRole('tablist', { name: 'Open tabs' });
const tab = (win, title) => appTabs(win).getByRole('tab', { name: new RegExp(`^${title}`) });
const scrollTop = (win) => preview(win).evaluate((el) => el.scrollTop);
const selectedTab = (win) => appTabs(win).locator('[role="tab"][aria-selected="true"]');
const preview = (win) => win.getByTestId('markdown-preview');
const title = (win) => win.getByTestId('viewer-title');
/** The marker each list in `root` really shows, once the app's own CSS has been applied. */
const listMarkers = (root) =>
  root.locator('ol, ul').evaluateAll((lists) => lists.map((l) => getComputedStyle(l).listStyleType));
const LIST_MARKERS = [
  'decimal', 'lower-alpha', 'upper-alpha', 'lower-roman', 'upper-roman', // numbered lists
  'disc', 'circle', 'square', // bullets, one inside the other
  'none', // checkboxes stand in for bullets
];

/** Open a file from the Viewer's file list, opening its folder first if needed. */
async function openFromTree(win, folder, fileName) {
  const file = win.getByTestId('viewer').getByText(fileName, { exact: true }).first();
  if (!(await file.isVisible().catch(() => false))) {
    await win.getByTestId('viewer').getByText(folder, { exact: true }).first().click();
  }
  await file.click();
}

async function openViewer(win, projectPath) {
  await openProject(win, projectPath);
  await openNav(win, 'Viewer');
  await expect(tab(win, 'Viewer')).toHaveAttribute('aria-selected', 'true');
}

test.describe('Viewer', () => {
  test('opens the README as a preview, with no way to change files', async ({ viewer }) => {
    const { win, projectPath } = viewer;
    await openViewer(win, projectPath);
    // createProject writes a README headed with the project's name
    await expect(title(win)).toHaveText('README.md');
    // The tab is named after the open file, like an Editor tab
    await expect(selectedTab(win)).toHaveText(/^Viewer - README\.md/);
    await expect(preview(win).locator('h1')).toHaveText('Viewer Project');
    // The default README template (#200): description filled in, and the Viewer is listed
    await expect(preview(win)).toContainText('Viewer tests');
    await expect(preview(win)).toContainText('Viewer: read your project the way it will look when exported');
    await expect(preview(win)).not.toContainText('{{');
    const v = win.getByTestId('viewer');
    // The file list keeps Find and Refresh but nothing that changes files
    await expect(v.getByTitle('Find in Files')).toBeVisible();
    await expect(v.getByTitle('Refresh files')).toBeVisible();
    for (const t of ['Upload file(s)', /^Create node in/, /^Create folder in/, /^Rename/]) {
      await expect(v.getByTitle(t)).toHaveCount(0);
    }
    await expect(v.locator('[draggable="true"]')).toHaveCount(0);
  });

  test('a page shows its details, links and attachments, view-only', async ({ viewer }) => {
    const { win, projectPath } = viewer;
    await openViewer(win, projectPath);
    await openFromTree(win, 'nodes', 'alpha.md');
    await expect(title(win)).toHaveText('Alpha');
    await expect(preview(win)).toContainText('Alpha page text.');

    const details = win.getByTestId('page-details');
    if (!(await win.getByTestId('detail-row-chapter').isVisible().catch(() => false))) {
      await win.getByTestId('page-details-toggle').click();
    }
    await expect(win.getByTestId('detail-text-chapter')).toHaveText('3');
    await expect(details.locator('input, form')).toHaveCount(0);

    const links = win.getByTestId('links-pane');
    await expect(links.getByRole('button', { name: 'Beta', exact: true })).toBeVisible();
    await expect(links.getByRole('button', { name: 'Remove' })).toHaveCount(0);

    const attachments = win.getByTestId('attachments-pane');
    await expect(attachments.getByText('pic.png')).toBeVisible();
    await expect(attachments.getByRole('button', { name: 'Open File' })).toBeVisible();
    await expect(attachments.getByRole('button', { name: 'Unattach' })).toHaveCount(0);
    await expect(attachments.getByRole('button', { name: 'Delete File' })).toHaveCount(0);
  });

  test('lists show their numbers, letters and bullets in the Viewer, Editor and Tasks', async ({ viewer }) => {
    const { win, projectPath } = viewer;
    await openViewer(win, projectPath);
    await openFromTree(win, 'nodes', 'lists.md');
    await expect(title(win)).toHaveText('Lists');
    await expect(preview(win).locator('ol').first()).toBeVisible();
    expect(await listMarkers(preview(win))).toEqual(LIST_MARKERS);

    await win.getByTestId('viewer-open-tasks').click();
    await win.getByRole('button', { name: 'Node Content Preview' }).click();
    const taskPreview = win.locator('.prose', { has: win.locator('.markdown-preview') });
    await expect(taskPreview.locator('ol').first()).toBeVisible();
    expect(await listMarkers(taskPreview)).toEqual(LIST_MARKERS);
    await win.locator('.fixed.inset-0.bg-black\\/50 .border-b button').last().click(); // close

    await tab(win, 'Viewer').locator('span').first().click();
    await win.getByTestId('viewer-open-editor').click();
    await expect(tab(win, 'lists.md')).toHaveAttribute('aria-selected', 'true');
    await win.getByTitle('Toggle preview').click();
    await expect(preview(win).locator('ol').first()).toBeVisible();
    expect(await listMarkers(preview(win))).toEqual(LIST_MARKERS);
  });

  test('links in the page and in Links open the page in the Viewer', async ({ viewer }) => {
    const { win, projectPath } = viewer;
    await openViewer(win, projectPath);
    await openFromTree(win, 'nodes', 'start.md');
    await expect(title(win)).toHaveText('Start');
    // A link in a page's preview
    await preview(win).getByRole('link', { name: 'Alpha' }).click();
    await expect(title(win)).toHaveText('Alpha');
    // A link in Alpha's preview
    await preview(win).getByRole('link', { name: 'Beta' }).click();
    await expect(title(win)).toHaveText('Beta');
    await expect(preview(win)).toContainText('Beta page text.');
    // Back to Alpha, then through the Links pane
    await openFromTree(win, 'nodes', 'alpha.md');
    await expect(title(win)).toHaveText('Alpha');
    await win.getByTestId('links-pane').getByRole('button', { name: 'Beta', exact: true }).click();
    await expect(title(win)).toHaveText('Beta');
    await expect(selectedTab(win)).toHaveText(/^Viewer - beta\.md/);
  });

  test('uploads show inline: picture, PDF, text, and a card for other files', async ({ viewer }) => {
    const { win, projectPath } = viewer;
    await openViewer(win, projectPath);
    await openFromTree(win, 'uploads', 'pic.png');
    const img = win.getByTestId('viewer-image').locator('img');
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el) => el.naturalWidth)).toBe(2);

    await openFromTree(win, 'uploads', 'doc.pdf');
    await expect(win.getByTestId('viewer-pdf').locator('iframe')).toHaveAttribute('src', /^blob:/);
    // The Editor can't open a PDF, so there's no button for it
    await expect(win.getByTestId('viewer-open-editor')).toHaveCount(0);

    await openFromTree(win, 'uploads', 'notes.txt');
    await expect(win.getByTestId('viewer-text')).toContainText('Plain notes text.');

    await openFromTree(win, 'uploads', 'data.bin');
    const card = win.getByTestId('viewer-file-card');
    await expect(card).toContainText('data.bin');
    await expect(card.getByRole('button', { name: 'Open File' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Show in Folder' })).toBeVisible();
  });

  test('Open in Editor and Open in Tasks hand the page over', async ({ viewer }) => {
    const { win, projectPath } = viewer;
    await openViewer(win, projectPath);
    // Beta is not tracked as a task: no Open in Tasks
    await openFromTree(win, 'nodes', 'beta.md');
    await expect(title(win)).toHaveText('Beta');
    await expect(win.getByTestId('viewer-open-tasks')).toHaveCount(0);

    await openFromTree(win, 'nodes', 'alpha.md');
    await expect(title(win)).toHaveText('Alpha');
    await win.getByTestId('viewer-open-tasks').click();
    await expect(win.getByRole('heading', { name: 'Alpha' }).first()).toBeVisible();
    expect(win.url()).toContain('#/tasks');
    // Tasks opens in its own tab; the Viewer tab keeps its page
    await expect(selectedTab(win)).toHaveText(/^Tasks/);
    await expect(tab(win, 'Viewer - alpha.md')).toHaveAttribute('aria-selected', 'false');
    const dialog = win.locator('.fixed.inset-0.bg-black\\/50');
    await dialog.locator('.border-b button').last().click(); // close
    await expect(dialog).toHaveCount(0);

    // The Viewer tab still shows Alpha
    await tab(win, 'Viewer').locator('span').first().click();
    await expect(title(win)).toHaveText('Alpha');
    await expect(selectedTab(win)).toHaveText(/^Viewer - alpha\.md/);

    await win.getByTestId('viewer-open-editor').click();
    await expect(tab(win, 'alpha.md')).toHaveAttribute('aria-selected', 'true');
    await expect(win.locator('.monaco-editor .view-lines').first()).toContainText('Alpha page text.');
    // The Editor still has its editing controls
    await expect(win.getByTestId('links-pane').getByRole('button', { name: 'Remove' })).toBeVisible();
  });

  test('the Viewer tab keeps your place in the page, after switching tabs and after a restart', async ({ viewer }) => {
    const { win, projectPath, relaunch } = viewer;
    await openViewer(win, projectPath);
    await openFromTree(win, 'nodes', 'long.md');
    await expect(preview(win)).toContainText('Paragraph 120');
    await preview(win).hover();
    await win.mouse.wheel(0, 1500);
    await expect.poll(() => scrollTop(win)).toBeGreaterThan(1000);
    const place = await scrollTop(win);
    await win.waitForTimeout(600); // the place is saved shortly after scrolling stops

    // Switch away and back
    await openNav(win, 'Dashboard');
    await tab(win, 'Viewer').locator('span').first().click();
    await expect(title(win)).toHaveText('Long');
    await expect.poll(() => scrollTop(win)).toBe(place);

    // Another page opens at the top
    await openFromTree(win, 'nodes', 'beta.md');
    await expect(preview(win)).toContainText('Beta page text.');
    await expect.poll(() => scrollTop(win)).toBe(0);
    // ...and going back to the long page there starts at the top too
    await openFromTree(win, 'nodes', 'long.md');
    await expect(preview(win)).toContainText('Paragraph 120');
    await expect.poll(() => scrollTop(win)).toBe(0);

    // Scroll again, then restart the app
    await preview(win).hover();
    await win.mouse.wheel(0, 1200);
    await expect.poll(() => scrollTop(win)).toBeGreaterThan(800);
    const place2 = await scrollTop(win);
    await win.waitForTimeout(600);
    const win2 = await relaunch();
    await openProject(win2, projectPath);
    await expect(selectedTab(win2)).toHaveText(/^Viewer - long\.md/);
    await expect(title(win2)).toHaveText('Long');
    await expect.poll(() => scrollTop(win2)).toBe(place2);
  });

  test('the file list buttons stay in place as folders are opened (#231)', async ({ viewer }) => {
    const { win, projectPath } = viewer;
    await fs.mkdir(path.join(projectPath, 'nodes', ...DEEP_FOLDERS), { recursive: true });
    await openViewer(win, projectPath);
    const v = win.getByTestId('viewer');
    await v.getByRole('button', { name: 'nodes', exact: true }).click();
    await checkFilesButtonsStay(v, 3);
  });

  test('Find in Files keeps every folder, and closing it leaves the list as it was', async ({ viewer }) => {
    const { win, projectPath } = viewer;
    await openViewer(win, projectPath);
    const v = win.getByTestId('viewer');
    const folder = (name) => v.getByText(name, { exact: true }).first();
    for (const name of ['nodes', 'templates', 'uploads']) await expect(folder(name)).toBeVisible();

    // Opening Find, before typing anything, leaves every folder in the list
    await v.getByTitle('Find in Files').click();
    await win.waitForTimeout(1500);
    for (const name of ['nodes', 'templates', 'uploads']) await expect(folder(name)).toBeVisible();
    // A search narrows the list to the folders with matches, opened
    await v.getByPlaceholder('Find in files...').fill('Beta page text');
    await expect(v.getByText('beta.md', { exact: true }).first()).toBeVisible();

    await v.getByTitle('Close Find').click();
    for (const name of ['nodes', 'templates', 'uploads']) await expect(folder(name)).toBeVisible();
    // The Find button toggles it too
    await v.getByTitle('Find in Files').click();
    await v.getByTitle('Find in Files').click();
    for (const name of ['nodes', 'templates', 'uploads']) await expect(folder(name)).toBeVisible();
  });

  test('Contents lists the page\'s headings and goes to them', async ({ viewer }) => {
    const { win, projectPath } = viewer;
    await openViewer(win, projectPath);
    await openFromTree(win, 'nodes', 'story.md');
    await expect(preview(win)).toContainText('Line 40.');

    await win.getByTestId('viewer-pane-contents').click();
    const contents = win.getByTestId('viewer-contents');
    // The page's title heading isn't listed; its sections are, with sub-headings folded away
    await expect(contents.getByRole('button', { name: 'Story', exact: true })).toHaveCount(0);
    await expect(contents.getByRole('button', { name: 'Setting', exact: true })).toBeVisible();
    await expect(contents.getByRole('button', { name: 'Characters', exact: true })).toBeVisible();
    await expect(contents.getByRole('button', { name: 'The river', exact: true })).toHaveCount(0);
    await contents.getByRole('button', { name: 'Show headings under Setting' }).click();
    await contents.getByRole('button', { name: 'The river', exact: true }).click();
    await expect.poll(() => scrollTop(win)).toBeGreaterThan(0);
    await expect(contents.getByRole('button', { name: 'The river', exact: true })).toHaveAttribute('aria-current', 'location');
    await contents.getByRole('button', { name: 'Characters', exact: true }).click();
    await expect(contents.getByRole('button', { name: 'Characters', exact: true })).toHaveAttribute('aria-current', 'location');

    // Contents stays chosen when you come back to the tab
    await openNav(win, 'Dashboard');
    await tab(win, 'Viewer').locator('span').first().click();
    await expect(win.getByTestId('viewer-pane-contents')).toHaveAttribute('aria-selected', 'true');
    await expect(win.getByTestId('viewer-contents').getByRole('button', { name: 'Characters', exact: true })).toBeVisible();

    // Back to Files, which kept its open folder; a file that isn't a page has no contents
    await win.getByTestId('viewer-pane-files').click();
    await openFromTree(win, 'uploads', 'notes.txt');
    await win.getByTestId('viewer-pane-contents').click();
    await expect(win.getByTestId('viewer-contents-empty')).toHaveText('Only pages have contents.');
  });

  test('the side pane, open folders and open headings come back after switching tabs and a restart', async ({ viewer }) => {
    const { win, projectPath, relaunch } = viewer;
    await openViewer(win, projectPath);
    await openFromTree(win, 'uploads', 'notes.txt');
    await openFromTree(win, 'nodes', 'story.md');
    await expect(preview(win)).toContainText('Line 40.');
    await win.getByTestId('viewer-pane-contents').click();
    await win.getByTestId('viewer-contents').getByRole('button', { name: 'Show headings under Setting' }).click();
    const river = (w) => w.getByTestId('viewer-contents').getByRole('button', { name: 'The river', exact: true });
    await expect(river(win)).toBeVisible();

    const backToViewer = async (w) => {
      await openNav(w, 'Dashboard');
      await tab(w, 'Viewer').locator('span').first().click();
      await expect(title(w)).toHaveText('Story');
    };
    const filesShowOpenFolders = async (w) => {
      await w.getByTestId('viewer-pane-files').click();
      const list = w.getByTestId('viewer');
      await expect(list.getByText('story.md', { exact: true }).first()).toBeVisible();
      await expect(list.getByText('notes.txt', { exact: true }).first()).toBeVisible();
    };

    // Switching tabs keeps Contents, with Setting open, and the open folders
    await backToViewer(win);
    await expect(win.getByTestId('viewer-pane-contents')).toHaveAttribute('aria-selected', 'true');
    await expect(river(win)).toBeVisible();
    await filesShowOpenFolders(win);
    await win.getByTestId('viewer-pane-contents').click();

    // Hiding the pane is kept too
    await win.getByTestId('viewer-pane-hide').click();
    await expect(win.getByTestId('viewer-pane-contents')).toHaveCount(0);
    await expect(preview(win)).toContainText('Line 40.');
    await backToViewer(win);
    await expect(win.getByTestId('viewer-pane-show')).toBeVisible();
    await expect(win.getByTestId('viewer-pane-contents')).toHaveCount(0);
    await win.waitForTimeout(500);

    // ...and all of it after a restart
    const win2 = await relaunch();
    await openProject(win2, projectPath);
    await expect(title(win2)).toHaveText('Story');
    await expect(win2.getByTestId('viewer-pane-show')).toBeVisible();
    await win2.getByTestId('viewer-pane-show').click();
    await expect(win2.getByTestId('viewer-pane-contents')).toHaveAttribute('aria-selected', 'true');
    await expect(river(win2)).toBeVisible();
    await filesShowOpenFolders(win2);
  });
});
