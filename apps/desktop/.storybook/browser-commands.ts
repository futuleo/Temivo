import { defineBrowserCommand } from '@vitest/browser-playwright';
import type { BrowserContext } from 'playwright';

const violations = new WeakMap<BrowserContext, string[]>();

export const browserCommands = {
  validateExportPng: defineBrowserCommand(async ({ project }, data: string, width: number, height: number) => {
    const module = await project.vite.ssrLoadModule('/src/main/export-png.ts');
    const decode: unknown = module['decodeExportPng'];
    if (typeof decode !== 'function') throw new Error('The fixture PNG validator did not load.');
    const bytes: unknown = decode(data, width, height);
    if (!(bytes instanceof Uint8Array)) throw new Error('The fixture PNG validator returned invalid output.');
    return bytes.byteLength;
  }),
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
  dragBoard: defineBrowserCommand(async ({ page, iframe }, delta: { x: number; y: number }, cancel: boolean, hold = false) => {
    const board = iframe.getByRole('region', { name: /^Mind map canvas:/ });
    const bounds = await board.boundingBox();
    if (!bounds) throw new Error('The mounted canvas has no painted bounds.');
    const x = bounds.x + bounds.width - 12;
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta.x, y + delta.y, { steps: 5 });
    if (cancel) await page.keyboard.press('Escape');
    if (!hold) await page.mouse.up();
  }),
  wheelBoard: defineBrowserCommand(async ({ page, iframe }, delta: { x: number; y: number }, zoom: boolean) => {
    const bounds = await iframe.getByRole('region', { name: /^Mind map canvas:/ }).boundingBox();
    if (!bounds) throw new Error('The mounted canvas has no painted bounds.');
    await page.mouse.move(bounds.x + bounds.width - 12, bounds.y + bounds.height / 2);
    if (zoom) await page.keyboard.down('Control');
    try { await page.mouse.wheel(delta.x, delta.y); }
    finally { if (zoom) await page.keyboard.up('Control'); }
  }),
  dragNode: defineBrowserCommand(async ({ page, iframe }, delta: { x: number; y: number }, mode: 'finish' | 'escape' | 'cancel' | 'lost' | 'hold') => {
    const handle = iframe.getByRole('button', { name: 'Move selected node' });
    const bounds = await handle.boundingBox();
    if (!bounds) throw new Error('The selected card move handle is not painted.');
    await handle.evaluate((element) => {
      element.addEventListener('pointerdown', (event: { type: string }) => {
        if ('pointerId' in event) element.setAttribute('data-fixture-pointer', String(event.pointerId));
      }, { once: true });
    });
    const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta.x, y + delta.y, { steps: 5 });
    if (mode === 'escape') await page.keyboard.press('Escape');
    if (mode === 'cancel' || mode === 'lost') await handle.evaluate((element, action) => {
      const id = Number(element.getAttribute('data-fixture-pointer'));
      const view = element.ownerDocument.defaultView;
      if (!view) throw new Error('The card has no browser window.');
      if (action === 'lost') element.releasePointerCapture(id);
      else element.dispatchEvent(new view.PointerEvent('pointercancel', { pointerId: id, bubbles: true }));
    }, mode);
    if (mode !== 'hold') await page.mouse.up();
  }),
  releasePointer: defineBrowserCommand(async ({ page }) => { await page.mouse.up(); }),
  selectCardText: defineBrowserCommand(async ({ page, iframe }) => {
    const text = iframe.locator('[data-canvas-node="root"] .node-content strong');
    const bounds = await text.boundingBox();
    if (!bounds) throw new Error('The root card text is not painted.');
    const x = bounds.x + 2, y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + Math.min(70, bounds.width - 4), y, { steps: 5 });
    await page.mouse.up();
  }),
};
