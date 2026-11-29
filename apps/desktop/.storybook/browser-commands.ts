import { defineBrowserCommand } from '@vitest/browser-playwright';
import type { BrowserContext } from 'playwright';

const violations = new WeakMap<BrowserContext, string[]>();

export const browserCommands = {
  guardNetwork: defineBrowserCommand(async ({ page, context }) => {
    if (violations.has(context)) return;
    const denied: string[] = [];
    violations.set(context, denied);
    const origin = new URL(page.url()).origin;
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) await route.fallback();
      else {
        denied.push(`${url.protocol}//${url.host}${url.pathname}`);
        await route.abort('blockedbyclient');
      }
    });
  }),
  networkViolations: defineBrowserCommand(({ context }) => {
    const denied = violations.get(context);
    if (!denied) throw new Error('The browser network guard was not installed.');
    return denied;
  }),
  dragBoard: defineBrowserCommand(async ({ page, iframe }, delta: { x: number; y: number }, cancel: boolean) => {
    const board = iframe.getByRole('region', { name: /^Mind map canvas:/ });
    const bounds = await board.boundingBox();
    if (!bounds) throw new Error('The mounted canvas has no painted bounds.');
    const x = bounds.x + bounds.width - 12;
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta.x, y + delta.y, { steps: 5 });
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
  }),
  wheelBoard: defineBrowserCommand(async ({ page, iframe }, delta: { x: number; y: number }, zoom: boolean) => {
    const bounds = await iframe.getByRole('region', { name: /^Mind map canvas:/ }).boundingBox();
    if (!bounds) throw new Error('The mounted canvas has no painted bounds.');
    await page.mouse.move(bounds.x + bounds.width - 12, bounds.y + bounds.height / 2);
    if (zoom) await page.keyboard.down('Control');
    try { await page.mouse.wheel(delta.x, delta.y); }
    finally { if (zoom) await page.keyboard.up('Control'); }
  }),
};
