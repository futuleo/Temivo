import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import type { ExportRequest } from '../src/shared/desktop-api';
import { WorkspaceView } from '../src/renderer/src/app/WorkspaceView';
import { settingsFixture, workspaceFixture } from './fixtures';

it('accepts actual bounded canvas PNG with hostile saved text through the actual main-process validator', async () => {
  const { workspace, memory } = await workspaceFixture();
  const requests: ExportRequest[] = [];
  Object.assign(memory.api.files, { saveExport: async (request: ExportRequest) => {
    requests.push(request);
    return { ok: true, value: { status: 'completed', value: null } };
  } });
  workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields,
    text: '<script>alert(1)</script><image href="https://malicious.invalid"/> 😀' });
  workspace.applyDraft('one', 'root'); await workspace.save();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<WorkspaceView workspace={workspace} settings={settingsFixture()} aiReady />));
    await userEvent.click(page.getByRole('button', { name: 'Export map PNG…' }));
    await expect.poll(() => workspace.getSnapshot().filePending).toBe(false);
    expect(workspace.getSnapshot().fileError).toBeNull();
    const png = requests[0]!;
    if (png.kind !== 'png') throw new Error('Expected an actual PNG file request.');
    expect(await commands.validateExportPng(png.data, png.width, png.height)).toBeGreaterThan(100);
    expect(png.width * png.height).toBeLessThanOrEqual(16_000_000);
    expect(memory.generate).not.toHaveBeenCalled();
  } finally {
    await workspace.flushDraftRecovery();
    root.unmount();
    host.remove();
  }
});
