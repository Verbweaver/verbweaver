/**
 * Settings view, end to end (#107, #108): Appearance theme export, import, Save as Custom and
 * swatches; Profile Data Locations defaults and the restart prompt; Templates keeping edits and
 * restoring defaults, and new projects and Re-seed using the global templates (#201); the
 * Console Log keeping, following, saving and clearing the backend output (#207).
 * One app and project for the file.
 */
import { test as base, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildDesktop, ensureFrontend, launchApp, closeApp, createProject, openProject, stopFrontend, sleep,
} from '../../scripts/lib/electron-app.mjs';

const THEME_KEYS = [
  'background', 'foreground', 'primary', 'primaryForeground', 'secondary', 'secondaryForeground',
  'accent', 'accentForeground', 'muted', 'mutedForeground', 'border', 'input', 'ring', 'card',
  'cardForeground', 'popover', 'popoverForeground',
];
const cssName = (k) => `--${k.replace(/([A-Z])/g, '-$1').toLowerCase()}`;

const test = base.extend({
  settings: [async ({}, use) => {
    if (!process.env.E2E_SKIP_BUILD) buildDesktop();
    const frontend = await ensureFrontend({ preview: Boolean(process.env.E2E_PREVIEW) });
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vw-e2e-settings-'));
    const downloads = path.join(tmp, 'downloads');
    await fs.mkdir(downloads, { recursive: true });
    const profileDir = path.join(tmp, 'profile');
    const { app, win } = await launchApp({ profileDir });
    await app.evaluate(({ session }, [dir, sep]) => {
      session.defaultSession.on('will-download', (_e, item) => item.setSavePath(dir + sep + item.getFilename()));
    }, [downloads, path.sep]);
    const projectPath = path.join(tmp, 'Settings Project');
    await createProject(win, { name: 'Settings Project', description: 'Settings tests' }, projectPath);
    await openProject(win, projectPath);
    try {
      await use({ app, win, tmp, profileDir, downloads });
    } finally {
      await closeApp(app);
      await stopFrontend(frontend);
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }, { scope: 'worker', timeout: 5 * 60_000 }],
});

async function goTo(win, hash) {
  await win.evaluate((h) => { window.location.hash = h; }, hash);
  await sleep(500);
}

async function openAppearance(win, theme) {
  await goTo(win, '#/settings/appearance');
  await win.locator('#theme-select').selectOption(theme);
  await sleep(500);
}

/** The theme colours the page is actually using, read from CSS. */
function computedVars(win) {
  return win.evaluate(([keys, names]) => {
    const style = getComputedStyle(document.documentElement);
    return Object.fromEntries(keys.map((k, i) => [k, style.getPropertyValue(names[i]).trim()]));
  }, [THEME_KEYS, THEME_KEYS.map(cssName)]);
}

function persistedCustomVars(win) {
  return win.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const v = JSON.parse(localStorage.getItem(localStorage.key(i)) || 'null');
      if (v?.state && 'customVars' in v.state) return v.state.customVars;
    }
    return null;
  });
}

async function importFile(win, filePath) {
  const chooser = win.waitForEvent('filechooser');
  await win.getByRole('button', { name: 'Import Theme' }).click();
  await (await chooser).setFiles(filePath);
  await sleep(500);
}

test.describe('Settings', () => {
  test('#108: Export Theme saves every colour of a built-in theme', async ({ settings }) => {
    const { win, downloads } = settings;
    await openAppearance(win, 'dark');
    const file = path.join(downloads, 'verbweaver-theme.json');
    await fs.rm(file, { force: true });
    await win.getByRole('button', { name: 'Export Theme' }).click();
    await expect.poll(() => fs.access(file).then(() => true, () => false)).toBe(true);
    const exported = JSON.parse(await fs.readFile(file, 'utf8'));
    expect(Object.keys(exported.variables).sort()).toEqual([...THEME_KEYS].sort());
    expect(exported.variables).toEqual(await computedVars(win));
  });

  test('swatches show their own colour, including unsaved edits', async ({ settings }) => {
    const { win } = settings;
    await openAppearance(win, 'dark');
    const bg = (k) => win.getByTestId(`swatch-${k}`).evaluate((el) => getComputedStyle(el).backgroundColor);
    const probe = (hsl) => win.evaluate((v) => {
      const el = document.createElement('div');
      el.style.backgroundColor = `hsl(${v})`;
      document.body.appendChild(el);
      const c = getComputedStyle(el).backgroundColor;
      el.remove();
      return c;
    }, hsl);
    const vars = await computedVars(win);
    expect(await bg('primaryForeground')).toBe(await probe(vars.primaryForeground));
    await win.locator('#theme-var-primary').fill('120 60% 40%');
    expect(await bg('primary')).toBe(await probe('120 60% 40%'));
  });

  test('Save as Custom keeps the rest of the starting theme', async ({ settings }) => {
    const { win } = settings;
    await openAppearance(win, 'dark');
    const dark = await computedVars(win);
    await win.locator('#theme-var-ring').fill('300 70% 50%');
    await win.getByRole('button', { name: 'Save as Custom' }).click();
    await sleep(500);
    await expect(win.locator('#theme-select')).toHaveValue('custom');
    const saved = await persistedCustomVars(win);
    expect(Object.keys(saved).sort()).toEqual([...THEME_KEYS].sort());
    const now = await computedVars(win);
    expect(now.ring).toBe('300 70% 50%');
    expect(now.background).toBe(dark.background);
    expect(now.foreground).toBe(dark.foreground);
  });

  test('Import Theme reports bad files and fills in missing colours', async ({ settings }) => {
    const { win, tmp } = settings;
    await openAppearance(win, 'dark');
    const before = await computedVars(win);

    const notJson = path.join(tmp, 'not-a-theme.json');
    await fs.writeFile(notJson, 'this is not json');
    await importFile(win, notJson);
    await expect(win.getByRole('alert')).toContainText("isn't a theme file");
    await expect(win.locator('#theme-select')).toHaveValue('dark');

    const noColours = path.join(tmp, 'no-colours.json');
    await fs.writeFile(noColours, JSON.stringify({ name: 'x', variables: { nope: '1 2% 3%' } }));
    await importFile(win, noColours);
    await expect(win.getByRole('alert')).toContainText('has no theme colours');
    await expect(win.locator('#theme-select')).toHaveValue('dark');
    expect(await computedVars(win)).toEqual(before);

    const partial = path.join(tmp, 'partial.json');
    await fs.writeFile(partial, JSON.stringify({ name: 'shared', variables: { primary: '10 80% 50%' } }));
    await importFile(win, partial);
    await expect(win.getByRole('status').filter({ hasText: 'Theme imported' })).toBeVisible();
    await expect(win.locator('#theme-select')).toHaveValue('custom');
    const saved = await persistedCustomVars(win);
    expect(Object.keys(saved).sort()).toEqual([...THEME_KEYS].sort());
    const now = await computedVars(win);
    expect(now.primary).toBe('10 80% 50%');
    expect(now.background).toBe(before.background);
  });

  test('#107: Data Locations show real defaults and offer a restart after changes', async ({ settings }) => {
    const { app, win, tmp, profileDir } = settings;
    // Record relaunch/quit instead of restarting the app under test
    await app.evaluate(({ app: electronApp }) => {
      globalThis.__e2eCalls = [];
      globalThis.__e2eOrig = { relaunch: electronApp.relaunch, quit: electronApp.quit };
      electronApp.relaunch = () => { globalThis.__e2eCalls.push('relaunch'); };
      electronApp.quit = () => { globalThis.__e2eCalls.push('quit'); };
    });
    try {
      await goTo(win, '#/settings');
      const gitRoot = win.locator('#data-git-root');
      const notice = win.getByRole('status').filter({ hasText: 'Restart Verbweaver' });
      if (!process.env.GIT_PROJECTS_ROOT) {
        await expect(gitRoot).toHaveAttribute('placeholder', `Default: ${path.join(profileDir, 'git-repos')}`);
      }
      if (!process.env.DATABASE_URL) {
        await expect(win.locator('#data-db-url')).toHaveAttribute('placeholder', new RegExp(`${path.join(profileDir, 'verbweaver.db').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}$`));
      }
      await expect(notice).toHaveCount(0);

      // Saving without changes: no restart needed
      await win.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(win.getByText('Saved', { exact: true })).toBeVisible();
      await expect(notice).toHaveCount(0);

      // Change the location: the notice appears and stays after leaving Settings
      await gitRoot.fill(path.join(tmp, 'other-git-root'));
      await win.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(notice).toBeVisible();
      await goTo(win, '#/settings/appearance');
      await goTo(win, '#/settings');
      await expect(notice).toBeVisible();
      await expect(gitRoot).toHaveValue(path.join(tmp, 'other-git-root'));

      await notice.getByRole('button', { name: 'Restart now' }).click();
      await expect.poll(() => app.evaluate(() => globalThis.__e2eCalls)).toEqual(['relaunch', 'quit']);

      // Changing it back to the default: no restart needed any more
      await gitRoot.fill('');
      await win.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(notice).toHaveCount(0);
    } finally {
      await app.evaluate(({ app: electronApp }) => {
        Object.assign(electronApp, globalThis.__e2eOrig);
      });
    }
  });
});

test.describe('Settings → Templates (#201)', () => {
  const assetsReadme = () => fs.readFile(path.join(process.cwd(), 'assets', 'templates', 'projects', 'README.md'), 'utf-8');
  const fileButton = (win, p) => win.locator('ul li button', { hasText: new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`) });
  const setEditorText = (win, text) => win.evaluate((t) => window.monaco.editor.getModels().at(-1).setValue(t), text);

  test('keeps your edits, and restores defaults only when asked', async ({ settings }) => {
    const { win, profileDir } = settings;
    const base = path.join(profileDir, 'templates');
    const readme = path.join(base, 'project', 'README.md');
    const basic = path.join(base, 'templates', 'nodes', 'Basic.md');

    await goTo(win, '#/settings/templates');
    // Only the templates new projects and Re-seed use are listed
    await expect(fileButton(win, 'project/README.md')).toBeVisible();
    const listed = await win.locator('ul li button').allTextContents();
    expect(listed.every((t) => /^(project|templates)\//.test(t))).toBe(true);

    // Save an edit through the page; Refresh and reopening the page keep it
    await fileButton(win, 'project/README.md').click();
    await sleep(800);
    await setEditorText(win, 'MY README {{ PROJECT_NAME }}\n');
    await win.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => fs.readFile(readme, 'utf-8')).toBe('MY README {{ PROJECT_NAME }}\n');
    await win.getByRole('button', { name: /Refresh/ }).click();
    await sleep(1500);
    await goTo(win, '#/settings/appearance');
    await goTo(win, '#/settings/templates');
    await sleep(1500);
    expect(await fs.readFile(readme, 'utf-8')).toBe('MY README {{ PROJECT_NAME }}\n');

    // Restore Default replaces just the open template
    await fs.writeFile(basic, 'MY BASIC\n');
    await fileButton(win, 'project/README.md').click();
    await win.getByRole('button', { name: 'Restore Default' }).click();
    await win.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect.poll(() => fs.readFile(readme, 'utf-8')).toBe(await assetsReadme());
    await expect(win.getByRole('button', { name: 'Restore Default' })).toBeDisabled();
    expect(await fs.readFile(basic, 'utf-8')).toBe('MY BASIC\n');

    // Restore All Defaults lists what it will replace
    await win.getByRole('button', { name: /Refresh/ }).click();
    await sleep(1500);
    await win.getByRole('button', { name: /Restore All Defaults/ }).click();
    const dialog = win.locator('.fixed').filter({ hasText: 'Restore All Defaults' });
    await expect(dialog.getByText('templates/nodes/Basic.md', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect.poll(() => fs.readFile(basic, 'utf-8')).not.toBe('MY BASIC\n');
    await win.getByRole('button', { name: /Restore All Defaults/ }).click();
    await expect(win.getByText('All templates already match the defaults')).toBeVisible();
  });

  test('new projects and Re-seed both use your global templates', async ({ settings }) => {
    const { win, tmp, profileDir } = settings;
    const basic = path.join(profileDir, 'templates', 'templates', 'nodes', 'Basic.md');
    await goTo(win, '#/settings/templates');
    await sleep(1500);
    await fs.writeFile(basic, '---\ntitle: Basic\n---\nMY GLOBAL BASIC\n');

    const projectPath = path.join(tmp, 'Templates Project');
    await createProject(win, { name: 'Templates Project' }, projectPath);
    const projectBasic = path.join(projectPath, 'templates', 'nodes', 'Basic.md');
    expect(await fs.readFile(projectBasic, 'utf-8')).toContain('MY GLOBAL BASIC');
    // No second copy of the templates at the top of the folder
    expect(await fs.readdir(path.join(profileDir, 'templates'))).not.toContain('nodes');

    await openProject(win, projectPath);
    await fs.writeFile(projectBasic, 'changed in the project\n');
    await goTo(win, '#/settings/project');
    await win.getByRole('button', { name: /Re-seed templates into this project/ }).click();
    await expect(win.getByText('Templates re-seeded into this project')).toBeVisible();
    expect(await fs.readFile(projectBasic, 'utf-8')).toContain('MY GLOBAL BASIC');
  });
});

test.describe('Settings → Console Log (#207)', () => {
  /** Send junk to the backend port; uvicorn logs "Invalid HTTP request received". */
  async function pokeBackend(win) {
    const { port } = await win.evaluate(() => window.electronAPI.getBackendStatus());
    const net = await import('node:net');
    await new Promise((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => sock.write('NOT-HTTP console-log-e2e\r\n\r\n'));
      const done = () => { clearTimeout(timer); sock.destroy(); resolve(); };
      const timer = setTimeout(done, 3000);
      sock.on('data', done);
      sock.on('close', done);
      sock.on('error', done);
    });
  }

  test('shows earlier backend output, follows new lines, saves, clears, and keeps a log file', async ({ settings }) => {
    const { app, win, tmp, profileDir } = settings;
    await goTo(win, '#/settings/console-log');
    const log = win.getByTestId('console-log');

    // Lines from before the page was opened come from the main process buffer
    await expect(log).toContainText('--- Backend starting');
    await expect(log).toContainText('Uvicorn running on');

    // New lines show up while the page is open
    await pokeBackend(win);
    await expect(log).toContainText('Invalid HTTP request received', { timeout: 10_000 });

    // Save to file… writes what is shown
    const saved = path.join(tmp, 'console.log');
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, saved);
    await win.getByRole('button', { name: 'Save to file…' }).click();
    await expect.poll(async () => (await fs.readFile(saved, 'utf-8').catch(() => '')), { timeout: 10_000 })
      .toContain('Invalid HTTP request received');

    // Clear empties the view, and survives leaving and coming back
    await win.getByRole('button', { name: 'Clear' }).click();
    await expect(log).toContainText('No messages yet.');
    await goTo(win, '#/settings/appearance');
    await goTo(win, '#/settings/console-log');
    await expect(win.getByTestId('console-log')).toContainText('No messages yet.');

    // The log file in the profile keeps everything, including what was cleared
    const file = path.join(profileDir, 'logs', 'backend.log');
    await expect.poll(async () => (await fs.readFile(file, 'utf-8').catch(() => '')), { timeout: 10_000 })
      .toContain('Invalid HTTP request received');
    expect(await fs.readFile(file, 'utf-8')).toContain('--- Backend starting');
  });
});
