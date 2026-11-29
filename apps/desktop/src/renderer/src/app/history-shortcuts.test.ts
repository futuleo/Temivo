import { expect, it, vi } from 'vitest';
import { handleHistoryShortcut } from './history-shortcuts';

function event(overrides: Partial<Parameters<typeof handleHistoryShortcut>[0]> = {}) {
  return {
    key: 'z', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false,
    repeat: false, defaultPrevented: false, preventDefault: vi.fn(), ...overrides,
  };
}

it.each([
  { ctrlKey: true, metaKey: false, shiftKey: false },
  { ctrlKey: false, metaKey: true, shiftKey: false },
  { ctrlKey: true, metaKey: false, shiftKey: true },
  { ctrlKey: false, metaKey: true, shiftKey: true },
])('admits Cmd/Ctrl Z and Shift Z only when a history action succeeds: %j', (keys) => {
  const actions = { undo: vi.fn(() => true), redo: vi.fn(() => true) };
  const key = event({ ...keys, key: 'Z' });
  handleHistoryShortcut(key, false, actions);
  expect(keys.shiftKey ? actions.redo : actions.undo).toHaveBeenCalledOnce();
  expect(keys.shiftKey ? actions.undo : actions.redo).not.toHaveBeenCalled();
  expect(key.preventDefault).toHaveBeenCalledOnce();
});

it.each([
  { altKey: true }, { repeat: true }, { defaultPrevented: true },
  { ctrlKey: false, metaKey: false }, { key: 'y' },
])('does not intercept a non-history chord: %j', (override) => {
  const actions = { undo: vi.fn(), redo: vi.fn() };
  const key = event(override);
  handleHistoryShortcut(key, false, actions);
  expect(actions.undo).not.toHaveBeenCalled();
  expect(actions.redo).not.toHaveBeenCalled();
  expect(key.preventDefault).not.toHaveBeenCalled();
});

it('leaves native text undo and unavailable domain actions untouched', () => {
  const actions = { undo: vi.fn(() => false), redo: vi.fn(() => false) };
  const key = event();
  handleHistoryShortcut(key, true, actions);
  expect(actions.undo).not.toHaveBeenCalled();
  handleHistoryShortcut(key, false, actions);
  handleHistoryShortcut(event({ shiftKey: true }), false, actions);
  expect(key.preventDefault).not.toHaveBeenCalled();
});
