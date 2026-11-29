import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { WorkspaceView } from '../src/renderer/src/app/WorkspaceView';
import { NodeCanvas } from '../src/renderer/src/entities/map';
import { libraryFixture, settingsFixture, workspaceFixture } from './fixtures';

let cleanup: (() => Promise<void>) | undefined;
async function mount(width = 1000) {
  const fixture = await workspaceFixture();
  const host = document.createElement('div');
  host.style.width = `${width}px`;
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => root.render(<WorkspaceView workspace={fixture.workspace} settings={settingsFixture()} aiReady />));
  cleanup = async () => {
    await commands.releasePointer();
    await fixture.workspace.save();
    await fixture.workspace.flushDraftRecovery();
    root.unmount();
    host.remove();
  };
  const board = () => host.querySelector<HTMLElement>('.canvas-viewport')!;
  const scene = () => host.querySelector<HTMLElement>('.canvas-scene')!;
  await expect.poll(() => board().getBoundingClientRect().width).toBeGreaterThan(0);
  return { ...fixture, host, board, scene };
}
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

describe('Stage 3 trusted spatial canvas input in isolated Chromium', () => {
  it('double-clicks into the actual inline textarea, keeps native text undo/Enter/Tab, and closes Escape non-destructively', async () => {
    const { workspace, memory } = await mount();
    await userEvent.dblClick(page.getByRole('button', { name: /CENTRAL TOPIC.*First world/ }));
    const inline = page.getByRole('form', { name: 'Inline node editor' });
    const input = inline.getByRole('textbox', { name: 'Node text' });
    await expect.element(input).toHaveFocus();
    await userEvent.keyboard('{End} native typing');
    const typed = workspace.getDraft('one', 'root')!.fields.text;
    const modifier = navigator.platform.includes('Mac') ? 'Meta' : 'Control';
    await userEvent.keyboard(`{${modifier}>}z{/${modifier}}`);
    await expect.poll(() => workspace.getDraft('one', 'root')!.fields.text).not.toBe(typed);
    await userEvent.keyboard('{End}{Enter}next line');
    expect(workspace.getDraft('one', 'root')!.fields.text).toContain('\nnext line');
    await userEvent.tab();
    expect(workspace.currentDocument()?.map.nodes).toHaveLength(3);
    await userEvent.click(input);
    await userEvent.keyboard('{Escape}');
    await expect.element(inline).not.toBeInTheDocument();
    expect(workspace.getDraft('one', 'root')!.fields.text).toContain('\nnext line');
    expect(memory.saveLibrary).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole('button', { name: 'Edit text' }));
    await expect.element(page.getByRole('form', { name: 'Inline node editor' }).getByRole('textbox', { name: 'Node text' })).toHaveValue(workspace.getDraft('one', 'root')!.fields.text);
  });

  it('uses board Tab/Enter to quick-add with fresh IDs while modifiers, toolbar Tab, input Enter and Shift+Tab stay native', async () => {
    const { workspace, board, host } = await mount();
    board().focus({ preventScroll: true });
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    expect(board()).not.toHaveFocus();
    expect(workspace.currentDocument()?.map.nodes).toHaveLength(3);
    board().focus({ preventScroll: true });
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(workspace.currentDocument()?.map.nodes).toHaveLength(3);
    await userEvent.keyboard('{Tab}');
    await expect.poll(() => workspace.getSnapshot().saving).toBe(false);
    const child = workspace.getSnapshot().selectedNodes.get('one')!;
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === child)?.parentId).toBe('root');
    await expect.element(page.getByRole('form', { name: 'Inline node editor' }).getByRole('textbox', { name: 'Node text' })).toHaveFocus();
    const childCard = host.querySelector(`[data-canvas-node="${child}"]`)!;
    const cardBounds = childCard.getBoundingClientRect();
    for (const control of childCard.querySelectorAll('textarea, button')) {
      const bounds = control.getBoundingClientRect();
      expect(bounds.top).toBeGreaterThanOrEqual(cardBounds.top);
      expect(bounds.bottom).toBeLessThanOrEqual(cardBounds.bottom);
    }
    await userEvent.keyboard('Child{Enter}text');
    expect(workspace.currentDocument()?.map.nodes).toHaveLength(4);
    await userEvent.keyboard('{Escape}');
    board().focus({ preventScroll: true });
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => workspace.getSnapshot().saving).toBe(false);
    const sibling = workspace.getSnapshot().selectedNodes.get('one')!;
    expect(sibling).not.toBe(child);
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === sibling)?.parentId).toBe('root');
    expect(workspace.getDraft('one', child)?.fields.text).toBe('Child\ntext');
    await userEvent.keyboard('{Escape}');
    await userEvent.click(page.getByRole('button', { name: 'Zoom in' }));
    await userEvent.tab();
    expect(workspace.currentDocument()?.map.nodes).toHaveLength(5);
  });

  it('remembers separate cameras across linked-world/library navigation and preserves resizing rather than refitting', async () => {
    const { workspace, scene, host } = await mount();
    await commands.wheelBoard({ x: -90, y: -40 }, false);
    await commands.wheelBoard({ x: 0, y: -90 }, true);
    const before = getComputedStyle(scene()).transform;
    await userEvent.click(page.getByRole('button', { name: 'Open world linked from Protected branch' }));
    const second = getComputedStyle(scene()).transform;
    expect(second).not.toBe(before);
    await commands.wheelBoard({ x: 50, y: 30 }, false);
    const secondPanned = getComputedStyle(scene()).transform;
    await userEvent.click(page.getByRole('button', { name: '← Back a world' }));
    await expect.poll(() => getComputedStyle(scene()).transform).toBe(before);
    await userEvent.click(page.getByRole('button', { name: 'All maps' }));
    workspace.openWorld('two');
    await expect.poll(() => getComputedStyle(scene()).transform).toBe(secondPanned);
    const camera = new DOMMatrix(secondPanned);
    host.style.width = '900px';
    await expect.poll(() => new DOMMatrix(getComputedStyle(scene()).transform).e).toBeCloseTo(camera.e - 50, 1);
    expect(new DOMMatrix(getComputedStyle(scene()).transform).a).toBeCloseTo(camera.a);
  });

  it('drags only the explicit handle in canvas units, redraws edges/fit, and leaves domain state untouched', async () => {
    const { workspace, memory, scene, host, board } = await mount();
    const library = workspace.getSnapshot().library;
    const transform = getComputedStyle(scene()).transform;
    const edge = host.querySelector('path[data-edge-to="branch"]')!;
    const beforePath = edge.getAttribute('d');
    const card = host.querySelector<HTMLElement>('[data-canvas-node="root"]')!;
    const before = card.getBoundingClientRect();
    const scale = workspace.getSnapshot().canvasPresentations.get('one')!.camera!.viewport.scale;
    board().focus({ preventScroll: true });
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    await commands.dragNode({ x: 110, y: 60 }, 'finish');
    await expect.poll(() => workspace.getSnapshot().canvasPresentations.get('one')!.offsets.get('root')!.x).toBeCloseTo(110 / scale, 5);
    expect(card.getBoundingClientRect().left).toBeCloseTo(before.left + 110, 1);
    expect(card.getBoundingClientRect().top).toBeCloseTo(before.top + 60, 1);
    expect(edge.getAttribute('d')).not.toBe(beforePath);
    expect(getComputedStyle(scene()).transform).toBe(transform);
    expect(workspace.getSnapshot().library).toBe(library);
    expect(workspace.getSnapshot()).toMatchObject({ undoLabel: null, redoLabel: null, revision: 0, dirty: false });
    expect(memory.saveLibrary).not.toHaveBeenCalled();
    expect(memory.saveDrafts).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole('button', { name: 'Fit map' }));
    const clip = host.querySelector('.canvas-viewport')!.getBoundingClientRect();
    for (const node of host.querySelectorAll('[data-canvas-node]')) {
      const bounds = node.getBoundingClientRect();
      expect(bounds.left).toBeGreaterThanOrEqual(clip.left + 39);
      expect(bounds.right).toBeLessThanOrEqual(clip.right - 39);
      expect(bounds.top).toBeGreaterThanOrEqual(clip.top + 39);
      expect(bounds.bottom).toBeLessThanOrEqual(clip.bottom - 39);
    }
    await userEvent.click(page.getByRole('button', { name: 'Open world linked from Protected branch' }));
    expect(workspace.getSnapshot().canvasPresentations.get('two')!.offsets.size).toBe(0);
    await userEvent.click(page.getByRole('button', { name: '← Back a world' }));
    expect(workspace.getSnapshot().canvasPresentations.get('one')!.offsets.get('root')!.x).toBeCloseTo(110 / scale);
  });

  it.each(['escape', 'cancel', 'lost'] as const)('rolls back actual card pointer %s and permits a subsequent drag', async (mode) => {
    const { workspace, host } = await mount();
    const card = host.querySelector<HTMLElement>('[data-canvas-node="root"]')!;
    const before = card.style.cssText;
    await commands.dragNode({ x: 90, y: 40 }, mode);
    await expect.poll(() => card.style.cssText).toBe(before);
    expect(workspace.getSnapshot().canvasPresentations.get('one')!.offsets.size).toBe(0);
    await commands.dragNode({ x: 30, y: 20 }, 'finish');
    await expect.poll(() => workspace.getSnapshot().canvasPresentations.get('one')!.offsets.has('root')).toBe(true);
  });

  it('keeps jitter as a click and rolls back unmounted drag previews without leaking into another map', async () => {
    const { workspace, host } = await mount();
    const card = host.querySelector<HTMLElement>('[data-canvas-node="root"]')!;
    const before = card.style.cssText;
    await commands.dragNode({ x: 2, y: 1 }, 'finish');
    expect(card.style.cssText).toBe(before);
    expect(workspace.getSnapshot().canvasPresentations.get('one')!.offsets.size).toBe(0);
    await commands.dragNode({ x: 80, y: 40 }, 'hold');
    await expect.poll(() => card.style.cssText).not.toBe(before);
    workspace.openWorld('two');
    await commands.releasePointer();
    await expect.poll(() => workspace.currentDocument()?.map.id).toBe('two');
    expect(workspace.getSnapshot().canvasPresentations.get('one')!.offsets.size).toBe(0);
    expect(workspace.getSnapshot().canvasPresentations.get('two')!.offsets.size).toBe(0);
  });

  it('keyboard-moves and resets the real 350px/200% card handle with focused-control reveal and stationary overlays', async () => {
    const { workspace, board, host } = await mount(350);
    for (let count = 0; count < 30; count += 1) {
      const zoom = host.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!;
      if (zoom.disabled) break;
      await userEvent.click(page.getByRole('button', { name: 'Zoom in' }));
    }
    await commands.wheelBoard({ x: 1500, y: 1000 }, false);
    const handle = host.querySelector<HTMLButtonElement>('[data-move-node="root"]')!;
    board().focus({ preventScroll: true });
    // Shift+Tab is the documented way to leave the board without adding a child.
    handle.focus({ preventScroll: true });
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    await userEvent.tab();
    expect(handle).toHaveFocus();
    const clip = board().getBoundingClientRect(), bounds = handle.getBoundingClientRect();
    expect(bounds.left).toBeGreaterThanOrEqual(clip.left + 63);
    expect(bounds.right).toBeLessThanOrEqual(clip.right - 63);
    expect(bounds.top).toBeGreaterThanOrEqual(clip.top + 63);
    expect(bounds.bottom).toBeLessThanOrEqual(clip.bottom - 63);
    const overlays = ['.canvas-toolbar', '.canvas-caption', '.canvas-help'].map((selector) => host.querySelector(selector)!.getBoundingClientRect().toJSON());
    await userEvent.keyboard('{ArrowRight}{ArrowDown}');
    await expect.poll(() => workspace.getSnapshot().canvasPresentations.get('one')!.offsets.get('root')).toEqual({ x: 16, y: 16 });
    await userEvent.keyboard('{Control>}{ArrowRight}{/Control}');
    expect(workspace.getSnapshot().canvasPresentations.get('one')!.offsets.get('root')).toEqual({ x: 16, y: 16 });
    await userEvent.keyboard('{Home}');
    expect(workspace.getSnapshot().canvasPresentations.get('one')!.offsets.has('root')).toBe(false);
    expect(['.canvas-toolbar', '.canvas-caption', '.canvas-help'].map((selector) => host.querySelector(selector)!.getBoundingClientRect().toJSON())).toEqual(overlays);
    expect(getComputedStyle(board()).overflow).toBe('clip');
    expect(board().scrollLeft).toBe(0);
  });

  it('supports presentation-only keyboard drag in a standalone canvas with no workspace callbacks', async () => {
    const host = document.createElement('div');
    host.style.cssText = 'width:900px;height:650px';
    document.body.append(host);
    const root = createRoot(host);
    flushSync(() => root.render(<NodeCanvas document={libraryFixture().documents[0]!} links={[]} selectedNodeId="root"
      expandedNodeIds={['root', 'branch']} onSelect={() => undefined} onToggle={() => undefined} onOpenWorld={() => undefined} />));
    cleanup = async () => { await commands.releasePointer(); root.unmount(); host.remove(); };
    const card = host.querySelector<HTMLElement>('[data-canvas-node="root"]')!;
    const left = card.style.left;
    await userEvent.click(page.getByRole('button', { name: 'Move selected node' }));
    await userEvent.keyboard('{ArrowLeft}{ArrowUp}');
    expect(card.style.left).not.toBe(left);
    await userEvent.keyboard('{Home}');
    expect(card.style.left).toBe(left);
    await commands.dragNode({ x: 40, y: 25 }, 'finish');
    expect(card.style.left).not.toBe(left);
    await userEvent.keyboard('{Home}');
    expect(card.style.left).toBe(left);
    await userEvent.keyboard('x');
  });

  it('keeps actual inline Apply/Cancel keyboard-visible on a narrow 350px high-zoom board and handles native textarea wheel', async () => {
    const { workspace, host, board, scene } = await mount(350);
    for (let count = 0; count < 30 && !host.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!.disabled; count += 1) {
      await userEvent.click(page.getByRole('button', { name: 'Zoom in' }));
    }
    await commands.wheelBoard({ x: 2000, y: 1500 }, false);
    await userEvent.click(page.getByRole('button', { name: 'Edit text' }));
    const inline = page.getByRole('form', { name: 'Inline node editor' });
    await userEvent.clear(inline.getByRole('textbox', { name: 'Node text' }));
    await userEvent.keyboard('First world draft');
    const textarea = host.querySelector<HTMLTextAreaElement>('.node-inline-editor textarea')!;
    const inputBounds = textarea.getBoundingClientRect(), boardBounds = board().getBoundingClientRect();
    expect(inputBounds.left).toBeGreaterThanOrEqual(boardBounds.left + 63);
    expect(inputBounds.right).toBeLessThanOrEqual(boardBounds.right - 63);
    expect(inputBounds.top).toBeGreaterThanOrEqual(boardBounds.top + 63);
    expect(inputBounds.bottom).toBeLessThanOrEqual(boardBounds.bottom - 63);
    const transform = getComputedStyle(scene()).transform;
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 50 });
    textarea.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(false);
    expect(getComputedStyle(scene()).transform).toBe(transform);
    for (const label of ['Apply draft', 'Cancel editing']) {
      await userEvent.tab();
      await expect.element(inline.getByRole('button', { name: label })).toHaveFocus();
      const target = document.activeElement!.getBoundingClientRect();
      const clip = board().getBoundingClientRect();
      expect(target.left).toBeGreaterThanOrEqual(clip.left + 63);
      expect(target.top).toBeGreaterThanOrEqual(clip.top + 63);
      expect(target.right).toBeLessThanOrEqual(clip.right - 63);
      expect(target.bottom).toBeLessThanOrEqual(clip.bottom - 63);
    }
    await userEvent.keyboard('{Enter}');
    expect(workspace.getDraft('one', 'root')!.fields.text).toBe('First world draft');
    await expect.element(inline).not.toBeInTheDocument();
  });

  it('does not remember a transient board pan when navigation unmounts it before release', async () => {
    const { workspace, scene } = await mount();
    const camera = workspace.getSnapshot().canvasPresentations.get('one')!.camera;
    const before = getComputedStyle(scene()).transform;
    await commands.dragBoard({ x: 60, y: 30 }, false, true);
    expect(getComputedStyle(scene()).transform).not.toBe(before);
    expect(workspace.getSnapshot().canvasPresentations.get('one')!.camera?.viewport).toEqual(camera?.viewport);
    workspace.openWorld('two');
    await commands.releasePointer();
    workspace.openWorld('one');
    await expect.poll(() => getComputedStyle(scene()).transform).toBe(before);
  });

  it('allows card text selection without starting card dragging, board panning or inline applying', async () => {
    const { workspace, memory, scene } = await mount();
    const library = workspace.getSnapshot().library;
    const before = getComputedStyle(scene()).transform;
    await commands.selectCardText();
    expect(window.getSelection()?.toString()).not.toBe('');
    expect(workspace.getSnapshot().canvasPresentations.get('one')!.offsets.size).toBe(0);
    expect(getComputedStyle(scene()).transform).toBe(before);
    expect(workspace.getSnapshot().library).toBe(library);
    await expect.element(page.getByRole('form', { name: 'Inline node editor' })).not.toBeInTheDocument();
    expect(memory.saveLibrary).not.toHaveBeenCalled();
  });

  it('rolls back a held card drag when resize changes the painted camera', async () => {
    const { workspace, host } = await mount();
    const card = host.querySelector<HTMLElement>('[data-canvas-node="root"]')!;
    const before = card.style.cssText;
    await commands.dragNode({ x: 80, y: 40 }, 'hold');
    expect(card.style.cssText).not.toBe(before);
    host.style.width = '900px';
    await expect.poll(() => card.style.cssText).toBe(before);
    await commands.releasePointer();
    expect(workspace.getSnapshot().canvasPresentations.get('one')!.offsets.size).toBe(0);
  });
});
