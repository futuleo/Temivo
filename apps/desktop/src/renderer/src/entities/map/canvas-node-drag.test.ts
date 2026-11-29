import { describe, expect, it, vi } from 'vitest';
import { createNodeDrag } from './canvas-node-drag';

function fixture() {
  let captured = false;
  const target = {
    focus: vi.fn(), setPointerCapture: vi.fn(() => { captured = true; }),
    hasPointerCapture: vi.fn(() => captured), releasePointerCapture: vi.fn(() => { captured = false; }),
  };
  const preview = vi.fn(), commit = vi.fn();
  const drag = createNodeDrag(preview, commit);
  const input = { nodeId: 'node', pointerId: 7, pointerType: 'mouse', button: 0,
    point: { x: 10, y: 20 }, offset: { x: 50, y: -10 }, scale: 2, target, preventDefault: vi.fn() };
  return { drag, input, target, preview, commit };
}

describe('intentional card-handle pointer controller', () => {
  it('captures mouse/pen only, waits for 4 CSS px, and commits final coordinates in canvas units', () => {
    const { drag, input, preview, commit, target } = fixture();
    expect(drag.isActive()).toBe(false);
    drag.start(input);
    expect(drag.isActive()).toBe(true);
    expect(target.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(input.preventDefault).toHaveBeenCalledOnce();
    drag.start(input);
    expect(target.setPointerCapture).toHaveBeenCalledOnce();
    drag.move(8, { x: 500, y: 500 });
    drag.end(8, { x: 500, y: 500 });
    drag.cancel(8);
    drag.lost(8);
    drag.move(7, { x: NaN, y: 50 });
    drag.move(7, { x: 12, y: 22 });
    expect(preview).not.toHaveBeenCalled();
    drag.move(7, { x: 14, y: 20 });
    expect(preview).toHaveBeenLastCalledWith({ nodeId: 'node', offset: { x: 52, y: -10 } });
    drag.end(7, { x: 40, y: 60 });
    expect(commit).toHaveBeenCalledExactlyOnceWith('node', { x: 65, y: 10 });
    expect(preview).toHaveBeenLastCalledWith(null);
    expect(target.releasePointerCapture).toHaveBeenCalledOnce();
    expect(drag.isActive()).toBe(false);
    drag.start({ ...input, pointerType: 'pen' });
    drag.end(7, { x: 14, y: 20 });
    expect(commit).toHaveBeenLastCalledWith('node', { x: 52, y: -10 });
  });

  it('does not commit click jitter or nonfinite final coordinates, including no-active-gesture events', () => {
    const { drag, input, commit } = fixture();
    drag.move(7, input.point);
    drag.end(7, input.point);
    drag.cancel();
    drag.start(input);
    drag.end(7, { x: 13, y: 20 });
    drag.start(input);
    drag.end(7, { x: 50, y: Infinity });
    expect(commit).not.toHaveBeenCalled();
  });

  it('rolls back cancel, Escape, lost capture and unmount, with no domain/presentation commit', () => {
    const { drag, input, preview, commit, target } = fixture();
    drag.start(input);
    drag.move(7, { x: 50, y: 20 });
    drag.cancel(7);
    expect(preview).toHaveBeenLastCalledWith(null);
    drag.start(input);
    drag.cancel();
    drag.start(input);
    drag.move(7, { x: 50, y: 20 });
    drag.lost(7);
    drag.end(7, { x: 100, y: 20 });
    expect(commit).not.toHaveBeenCalled();
    expect(target.releasePointerCapture).toHaveBeenCalledTimes(2);
    drag.start(input);
    drag.move(7, { x: 50, y: 20 });
    drag.dispose();
    expect(commit).not.toHaveBeenCalled();
    expect(preview).toHaveBeenLastCalledWith(null);
    target.hasPointerCapture.mockReturnValue(false);
    drag.start(input);
    drag.dispose();
  });

  it('rejects touch, other buttons, bad starting points and invalid camera scales', () => {
    const { drag, input, target } = fixture();
    for (const patch of [
      { pointerType: 'touch' }, { button: 1 }, { button: 2 }, { point: { x: NaN, y: 1 } },
      { point: { x: 1, y: Infinity } }, { scale: 0 }, { scale: NaN }, { scale: -1 },
    ]) drag.start({ ...input, ...patch });
    expect(target.setPointerCapture).not.toHaveBeenCalled();
    drag.dispose();
  });
});
