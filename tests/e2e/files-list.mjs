/** Checks for the Files list shared by the Editor and the Viewer. */
import { expect } from '@playwright/test';

/** The header buttons of the Files list, left to right, and whether each is inside the list. */
export const filesHeader = (root) =>
  root.getByTestId('files-list').first().evaluate((list) => {
    const box = list.getBoundingClientRect();
    return Array.from(list.querySelectorAll('[data-testid="files-buttons"] button')).map((b) => {
      const r = b.getBoundingClientRect();
      return { x: Math.round(r.left - box.left), y: Math.round(r.top - box.top), inside: r.left >= box.left && r.right <= box.right + 0.5 };
    });
  });

/** The arrow that opens or closes a folder in the Files list; its `aria-expanded` says which. */
export const folderArrow = (root, name) =>
  root.getByTestId('files-list').getByRole('button', { name: new RegExp(`^(Open|Close) folder ${name}$`) }).first();

/** The folder's name in the Files list: a click selects it, a double-click opens or closes it. */
export const folderName = (root, name) =>
  root.getByTestId('files-list').getByRole('button', { name, exact: true }).first();

/** Names select, arrows and double-clicks open and close (#248). Starts with nodes/ closed; `file` is in it. */
export async function checkFolderClicks(root, file) {
  const arrow = folderArrow(root, 'nodes');
  const line = root.getByTestId('files-selected-folder');
  const page = root.getByTestId('files-list').getByRole('button', { name: file, exact: true });
  const isOpen = async (open) => {
    await expect(arrow).toHaveAttribute('aria-expanded', String(open));
    await expect(page).toHaveCount(open ? 1 : 0);
  };
  await isOpen(false);

  // The name only selects, whether the folder is closed or open
  await folderName(root, 'templates').click();
  await expect(line).toHaveAttribute('title', 'templates');
  await expect(folderArrow(root, 'templates')).toHaveAttribute('aria-expanded', 'false');

  // The arrow opens and closes, and keeps the selection
  await arrow.click();
  await isOpen(true);
  await expect(line).toHaveAttribute('title', 'templates');
  await folderName(root, 'nodes').click();
  await expect(line).toHaveAttribute('title', 'nodes');
  await isOpen(true);
  await folderName(root, 'templates').click();
  await arrow.click();
  await isOpen(false);
  await expect(line).toHaveAttribute('title', 'templates');

  // A double-click on the name selects and opens, and another closes. The rows must not move
  // when the selection changes, or the second click lands on another row.
  await folderName(root, 'nodes').dblclick();
  await expect(line).toHaveAttribute('title', 'nodes');
  await isOpen(true);
  await folderName(root, 'nodes').dblclick();
  await isOpen(false);
}

/** Folders inside each other, with names long enough to fill the Files list. */
export const DEEP_FOLDERS = ['The-first-long-folder-name', 'The-second-long-folder-name', 'Last-folder'];

/** Open DEEP_FOLDERS (under nodes/) one by one: the buttons stay put and inside the list (#231). */
export async function checkFilesButtonsStay(root, count) {
  const start = await filesHeader(root);
  expect(start).toHaveLength(count);
  expect(start.every((b) => b.inside)).toBe(true);
  let folder = 'nodes';
  for (const name of DEEP_FOLDERS) {
    folder += `/${name}`;
    await folderName(root, name).click();
    await folderArrow(root, name).click();
    const line = root.getByTestId('files-selected-folder');
    await expect(line).toHaveAttribute('title', folder);
    expect(await filesHeader(root)).toEqual(start);
    await expect(line.getByText(name, { exact: true })).toBeInViewport({ ratio: 1 });
  }
}
