import { expect, type Locator, type Page } from '@playwright/test';

type Box = { x: number; y: number; width: number; height: number };
const EPS = 1; // CSS px; subpixel rounding tolerance, not a visual defect allowance.

export function intersection(a: Box, b: Box) {
  return {
    width: Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
    height: Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  };
}

export async function visibleBoxes(locator: Locator, label: string): Promise<Box[]> {
  const boxes: Box[] = [];
  for (const item of await locator.all()) {
    if (!(await item.isVisible())) continue;
    const box = await item.boundingBox();
    if (box && box.width > 0 && box.height > 0) boxes.push(box);
  }
  expect(boxes.length, `${label}: no measurable elements; check fixture/selector`).toBeGreaterThan(0);
  return boxes;
}

/** Pass only actual tile bodies and separate headings, never intentional overlay badges. */
export async function expectDisjoint(headers: Locator, tiles: Locator) {
  const a = await visibleBoxes(headers, 'headers');
  const b = await visibleBoxes(tiles, 'tiles');
  for (const [i, head] of a.entries()) for (const [j, tile] of b.entries()) {
    const overlap = intersection(head, tile);
    expect(overlap.width > EPS && overlap.height > EPS, `heading ${i} intersects tile ${j}: ${JSON.stringify(overlap)}`).toBe(false);
  }
}

export async function expectTilesDisjoint(tiles: Locator) {
  const b = await visibleBoxes(tiles, 'tiles');
  for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) {
    const o = intersection(b[i], b[j]);
    expect(o.width > EPS && o.height > EPS, `tiles ${i}/${j} overlap`).toBe(false);
  }
}

export async function expectNoDocumentHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'document horizontal overflow (internal horizontal strips allowed)').toBeLessThanOrEqual(EPS);
}

export async function expectContained(child: Locator, parent: Locator) {
  const p = await parent.boundingBox();
  expect(p, 'parent must be measurable').not.toBeNull();
  if (!p) throw new Error('Parent missing');
  for (const b of await visibleBoxes(child, 'children')) {
    expect(b.x).toBeGreaterThanOrEqual(p.x - EPS);
    expect(b.y).toBeGreaterThanOrEqual(p.y - EPS);
    expect(b.x + b.width).toBeLessThanOrEqual(p.x + p.width + EPS);
    expect(b.y + b.height).toBeLessThanOrEqual(p.y + p.height + EPS);
  }
}

export async function captureBox(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Expected measurable item');
  return box;
}

/** Call while pointer is still held, with a stable sibling locator. Ensure page did not scroll. */
export async function expectSiblingMoved(sibling: Locator, before: Box, minPx = 4) {
  await expect.poll(async () => {
    const b = await sibling.boundingBox();
    return b ? Math.hypot(b.x - before.x, b.y - before.y) : 0;
  }, { message: 'Sibling must visibly move before drop' }).toBeGreaterThan(minPx);
}
