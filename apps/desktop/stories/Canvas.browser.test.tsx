import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { createMapDocument } from '@temivo/core';
import type { MapDocument } from '@temivo/core';
import { NodeCanvas } from '../src/renderer/src/entities/map';
import { libraryFixture } from './fixtures';

let unmount: (() => void) | undefined;

async function mount(document: MapDocument = libraryFixture().documents[0]!) {
  const host = window.document.createElement('div');
  host.style.cssText = 'width:350px;height:450px;margin:50px';
  window.document.body.append(host);
  const root = createRoot(host);
  const callbacks = { onSelect: vi.fn(), onToggle: vi.fn(), onOpenWorld: vi.fn() };
  flushSync(() => {
    root.render(<NodeCanvas document={document} links={libraryFixture().links}
      selectedNodeId={document.map.nodes[0]?.id ?? null}
      expandedNodeIds={document.map.nodes.map((node) => node.id)} {...callbacks} />);
  });
  unmount = () => { root.unmount(); host.remove(); };
  const board = host.querySelector<HTMLElement>('.canvas-viewport')!;
  const scene = host.querySelector<HTMLElement>('.canvas-scene')!;
  await expect.poll(() => board.getBoundingClientRect().width).toBe(350);
  return { host, board, scene, callbacks };
}

afterEach(() => { unmount?.(); unmount = undefined; });

describe('painted canvas in isolated Chromium with trusted browser input', () => {
  it('captures a pointer on empty space, pans beyond the board, and releases without selecting a node', async () => {
    const { board, scene, callbacks } = await mount();
    const before = new DOMMatrix(getComputedStyle(scene).transform);
    await commands.dragBoard({ x: 120, y: -45 }, false);
    await expect.poll(() => new DOMMatrix(getComputedStyle(scene).transform).e).toBeCloseTo(before.e + 120);
    expect(new DOMMatrix(getComputedStyle(scene).transform).f).toBeCloseTo(before.f - 45);
    expect(board).toHaveFocus();
    expect(board.classList.contains('is-panning')).toBe(false);
    expect(callbacks.onSelect).not.toHaveBeenCalled();
    expect(callbacks.onToggle).not.toHaveBeenCalled();
    expect(callbacks.onOpenWorld).not.toHaveBeenCalled();
  });

  it('Escape restores the pre-drag camera and releases the pointer', async () => {
    const { scene, board } = await mount();
    const before = getComputedStyle(scene).transform;
    await commands.dragBoard({ x: -110, y: 70 }, true);
    await expect.poll(() => getComputedStyle(scene).transform).toBe(before);
    expect(board.classList.contains('is-panning')).toBe(false);
    await commands.dragBoard({ x: 20, y: 15 }, false);
    expect(getComputedStyle(scene).transform).not.toBe(before);
  });

  it('wheel pans without native scroll, Ctrl-wheel zooms at the pointer, and board keys do not select cards', async () => {
    const { board, scene, callbacks } = await mount();
    const before = new DOMMatrix(getComputedStyle(scene).transform);
    await commands.wheelBoard({ x: 25, y: 50 }, false);
    await expect.poll(() => new DOMMatrix(getComputedStyle(scene).transform).f).toBeCloseTo(before.f - 50);
    expect(new DOMMatrix(getComputedStyle(scene).transform).e).toBeCloseTo(before.e - 25);
    expect(board.scrollLeft).toBe(0);
    expect(board.scrollTop).toBe(0);
    await commands.wheelBoard({ x: 0, y: -100 }, true);
    await expect.poll(() => new DOMMatrix(getComputedStyle(scene).transform).a).toBeGreaterThan(before.a);
    await userEvent.click(page.getByRole('region', { name: /^Mind map canvas:/ }), { position: { x: 338, y: 225 } });
    const panned = new DOMMatrix(getComputedStyle(scene).transform);
    await userEvent.keyboard('{ArrowRight}');
    await expect.poll(() => new DOMMatrix(getComputedStyle(scene).transform).e).toBeCloseTo(panned.e - 64);
    await userEvent.keyboard('f');
    await expect.poll(() => new DOMMatrix(getComputedStyle(scene).transform).a).toBeLessThan(before.a);
    const clip = board.getBoundingClientRect();
    for (const card of board.querySelectorAll('[data-canvas-node]')) {
      const bounds = card.getBoundingClientRect();
      expect(bounds.left).toBeGreaterThanOrEqual(clip.left + 40 - 1);
      expect(bounds.top).toBeGreaterThanOrEqual(clip.top + 40 - 1);
      expect(bounds.right).toBeLessThanOrEqual(clip.right - 40 + 1);
      expect(bounds.bottom).toBeLessThanOrEqual(clip.bottom - 40 + 1);
    }
    expect(getComputedStyle(board).overflow).toBe('clip');
    board.scrollLeft = 500;
    board.scrollTop = 500;
    expect(board.scrollLeft).toBe(0);
    expect(board.scrollTop).toBe(0);
    expect(callbacks.onSelect).not.toHaveBeenCalled();
  });

  it.each(['.node-content', '.world-link', '.branch-toggle'])(
    'keyboard-reveals the actual %s descendant bounds, not an invented whole-card rectangle',
    async (selector) => {
      const { board, host } = await mount();
      const zoomIn = host.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!;
      for (let index = 0; index < 30 && !zoomIn.disabled; index += 1) {
        await userEvent.click(page.getByRole('button', { name: 'Zoom in' }));
      }
      expect(zoomIn.disabled).toBe(true);
      await commands.wheelBoard({ x: 1700, y: 1100 }, false);
      const controls = [...host.querySelectorAll<HTMLButtonElement>(`[data-canvas-node="branch"] ${selector}`)];
      expect(controls).toHaveLength(1);
      const target = controls[0]!;
      // Tab into the descendant using native keyboard navigation, never focus() or fake bounds.
      board.focus({ preventScroll: true });
      let tabs = 0;
      while (window.document.activeElement !== target && tabs < 20) {
        await userEvent.tab();
        tabs += 1;
      }
      expect(target).toHaveFocus();
      expect(target.matches(':focus-visible')).toBe(true);
      await expect.poll(() => {
        const bounds = target.getBoundingClientRect();
        const clip = board.getBoundingClientRect();
        return bounds.left >= clip.left + 64 - 1 && bounds.top >= clip.top + 64 - 1
          && bounds.right <= clip.right - 64 + 1 && bounds.bottom <= clip.bottom - 64 + 1;
      }).toBe(true);
      expect(board.scrollLeft).toBe(0);
      expect(board.scrollTop).toBe(0);
    },
  );

  it('renders empty maps without an available focus action and disconnects listeners on unmount', async () => {
    const { board } = await mount(createMapDocument({ id: 'empty', title: '', nodes: [] }));
    await expect.element(page.getByText('A little space for a big idea.')).toBeVisible();
    await expect.element(page.getByRole('button', { name: 'Focus selected' })).toBeDisabled();
    unmount?.();
    unmount = undefined;
    expect(board.isConnected).toBe(false);
    const wheel = new WheelEvent('wheel', { deltaY: 40, cancelable: true });
    board.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(false);
  });
});
