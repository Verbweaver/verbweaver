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
  buildDesktop, ensureFrontend, launchApp, closeApp, createProject, openProject, stopProcessTree,
} from '../../scripts/lib/electron-app.mjs';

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
      if (frontend) stopProcessTree(frontend.pid);
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  },
});

const openNav = (win, name) => win.getByRole('link', { name, exact: true }).first().click();
const tab = (win, title) => win.getByRole('tab', { name: new RegExp(`^${title}`) });
const scrollTop = (win) => preview(win).evaluate((el) => el.scrollTop);
const selectedTab = (win) => win.locator('[role="tab"][aria-selected="true"]');
const preview = (win) => win.getByTestId('markdown-preview');
const title = (win) => win.getByTestId('viewer-title');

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
});
