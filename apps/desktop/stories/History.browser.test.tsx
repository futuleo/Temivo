import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { GenerationChange } from '@temivo/core';
import type { DesktopResult } from '../src/shared/desktop-api';
import { WorkspaceView } from '../src/renderer/src/app/WorkspaceView';
import { deferred, settingsFixture, workspaceFixture } from './fixtures';

let cleanup: (() => Promise<void>) | undefined;
async function mount() {
  const fixture = await workspaceFixture();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => root.render(<><WorkspaceView workspace={fixture.workspace} settings={settingsFixture()} aiReady />
    <input aria-label="Native input fixture" />
    <div contentEditable suppressContentEditableWarning role="textbox" aria-label="Native editable fixture" />
  </>));
  cleanup = async () => {
    await fixture.workspace.save();
    await fixture.workspace.flushDraftRecovery();
    root.unmount();
    host.remove();
  };
  return { ...fixture, host };
}
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

it('uses trusted Ctrl/Cmd Z and Shift Z outside editors for actual Undo/Redo and redo invalidation', async () => {
  const { workspace, memory } = await mount();
  workspace.renameMap('one', 'Changed title');
  await workspace.save();
  await userEvent.click(page.getByRole('heading', { name: 'Changed title', level: 1 }));
  await userEvent.keyboard('{Control>}z{/Control}');
  await expect.poll(() => workspace.getSnapshot().saving).toBe(false);
  await expect.element(page.getByRole('heading', { name: 'First world', level: 1 })).toBeVisible();
  await userEvent.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
  await expect.poll(() => workspace.getSnapshot().saving).toBe(false);
  await expect.element(page.getByRole('heading', { name: 'Changed title', level: 1 })).toBeVisible();
  await userEvent.keyboard('{Meta>}z{/Meta}');
  await expect.poll(() => workspace.getSnapshot().saving).toBe(false);
  await expect.element(page.getByRole('heading', { name: 'First world', level: 1 })).toBeVisible();
  await userEvent.keyboard('{Meta>}{Shift>}z{/Shift}{/Meta}');
  await expect.poll(() => workspace.getSnapshot().saving).toBe(false);
  expect(memory.library().library.documents[0]?.map.title).toBe('Changed title');
  workspace.undo();
  await workspace.save();
  workspace.renameMap('two', 'New action');
  await workspace.save();
  await expect.element(page.getByRole('button', { name: 'Redo', exact: true })).toBeDisabled();
  await userEvent.click(page.getByRole('heading', { name: 'First world', level: 1 }));
  await userEvent.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
  expect(memory.library().library.documents[0]?.map.title).toBe('First world');
  expect(workspace.getSnapshot().error).toBeNull();
});

it('leaves native textarea, input and contenteditable undo untouched instead of changing the library', async () => {
  const { workspace, memory, host } = await mount();
  workspace.renameMap('one', 'History must stay');
  await workspace.save();
  await userEvent.click(page.getByRole('button', { name: /^Node details/ }));
  const textarea = page.getByRole('textbox', { name: 'Node text', exact: true });
  await userEvent.click(textarea);
  await userEvent.keyboard('{End} native typing');
  const beforeUndo = workspace.getDraft('one', 'root')!.fields.text;
  const modifier = navigator.platform.includes('Mac') ? 'Meta' : 'Control';
  await userEvent.keyboard(`{${modifier}>}z{/${modifier}}`);
  await expect.poll(() => workspace.getDraft('one', 'root')!.fields.text).not.toBe(beforeUndo);
  await userEvent.click(page.getByRole('textbox', { name: 'Native input fixture' }));
  await userEvent.keyboard('Native input text');
  await userEvent.keyboard(`{${modifier}>}z{/${modifier}}`);
  await expect.element(page.getByRole('textbox', { name: 'Native input fixture' })).toHaveValue('');
  await userEvent.click(page.getByRole('textbox', { name: 'Native editable fixture' }));
  await userEvent.keyboard('Native editable text');
  await userEvent.keyboard(`{${modifier}>}z{/${modifier}}`);
  await expect.poll(() => host.querySelector('[contenteditable]')?.textContent).toBe('');
  expect(memory.library().library.documents[0]?.map.title).toBe('History must stay');
  expect(memory.saveLibrary).toHaveBeenCalledTimes(1);
  expect(workspace.getSnapshot().redoLabel).toBeNull();
  await expect.element(page.getByRole('button', { name: 'Undo: Rename map' })).toBeEnabled();
});

it('does not hijack dialog text undo or shortcuts while a modal is open', async () => {
  const { workspace, memory } = await mount();
  workspace.renameMap('one', 'History must stay');
  await workspace.save();
  await userEvent.click(page.getByRole('button', { name: 'Rename…' }));
  const input = page.getByRole('textbox', { name: 'Map title' });
  await userEvent.click(input);
  await userEvent.keyboard('{End} dialog typing');
  const modifier = navigator.platform.includes('Mac') ? 'Meta' : 'Control';
  await userEvent.keyboard(`{${modifier}>}z{/${modifier}}`);
  await expect.element(input).toHaveValue('History must stay');
  await userEvent.click(page.getByRole('button', { name: 'Cancel', exact: true }));
  expect(memory.saveLibrary).toHaveBeenCalledTimes(1);
  expect(memory.library().library.documents[0]?.map.title).toBe('History must stay');
  expect(workspace.getSnapshot().undoLabel).toBe('Rename map');
});

it('disables buttons and ignores trusted history hotkeys during saves/generation, then ignores late canceled AI', async () => {
  const { workspace, memory } = await mount();
  const saveGate = deferred<void>();
  const originalSave = memory.saveLibrary.getMockImplementation()!;
  memory.saveLibrary.mockImplementationOnce(async (library, revision) => {
    await saveGate.promise;
    return originalSave(library, revision);
  });
  workspace.renameMap('one', 'Pending title');
  try {
    await expect.element(page.getByRole('button', { name: 'Undo: Rename map' })).toBeDisabled();
    await userEvent.click(page.getByRole('heading', { name: 'Pending title', level: 1 }));
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(workspace.currentDocument()?.map.title).toBe('Pending title');
  } finally { saveGate.resolve(); }
  await workspace.save();
  const aiGate = deferred<DesktopResult<readonly GenerationChange[]>>();
  memory.generate.mockImplementationOnce(() => aiGate.promise);
  const generation = workspace.generate('one', 'root', 'expand');
  try {
    await expect.poll(() => memory.generate.mock.calls.length).toBe(1);
    await expect.element(page.getByRole('button', { name: 'Undo: Rename map' })).toBeDisabled();
    await userEvent.click(page.getByRole('heading', { name: 'Pending title', level: 1 }));
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(workspace.currentDocument()?.map.title).toBe('Pending title');
    await userEvent.click(page.getByRole('button', { name: 'Cancel generation' }));
    await userEvent.click(page.getByRole('heading', { name: 'Pending title', level: 1 }));
    await userEvent.keyboard('{Control>}z{/Control}');
    await expect.element(page.getByRole('heading', { name: 'First world', level: 1 })).toBeVisible();
  } finally {
    aiGate.resolve({ ok: true, value: [{ kind: 'upsert', nodeId: 'late', parentId: 'root', text: 'Late AI', description: '' }] });
    await generation;
  }
  await workspace.save();
  expect(workspace.currentDocument()?.map.nodes.some((node) => node.id === 'late')).toBe(false);
  expect(workspace.currentDocument()?.activeGeneration).toBeNull();
  expect(workspace.getSnapshot().error).toBeNull();
});
