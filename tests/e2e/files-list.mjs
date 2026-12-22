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
    await root.getByTestId('files-list').getByRole('button', { name, exact: true }).click();
    const line = root.getByTestId('files-selected-folder');
    await expect(line).toHaveAttribute('title', folder);
    expect(await filesHeader(root)).toEqual(start);
    await expect(line.getByText(name, { exact: true })).toBeInViewport({ ratio: 1 });
  }
}
