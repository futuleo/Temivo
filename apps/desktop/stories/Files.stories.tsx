import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { createCollection, editNode, exportMapMarkdown, exportMapSvg, serializeLibraryBackup } from '@temivo/core';
import type { ExportRequest, FileOutcome } from '../src/shared/desktop-api';
import { WorkspaceView } from '../src/renderer/src/app/WorkspaceView';
import { deferred, settingsFixture, workspaceFixture } from './fixtures';

async function fixture() {
  const base = await workspaceFixture();
  const selection = deferred<FileOutcome<string>>();
  const save = fn<(request: ExportRequest) => Promise<FileOutcome<null>>>(async () => ({ status: 'completed', value: null }));
  Object.assign(base.memory.api.files, {
    openBackup: fn(async () => ({ ok: true as const, value: await selection.promise })),
    saveExport: fn(async (request: ExportRequest) => ({ ok: true as const, value: await save(request) })),
  });
  return { ...base, selection, save };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const meta = {
  title: 'Workspace/Portable library files',
  loaders: [async () => ({ fixture: await fixture() })],
  render: (_args, { loaded }) => {
    const value = loaded['fixture'] as Fixture;
    return <>
      <WorkspaceView workspace={value.workspace} settings={settingsFixture()} aiReady />
      <label>Native JSON file selection fixture<input type="file" accept=".json,application/json" onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        if (file) void file.text().then((content) => value.selection.resolve({ status: 'completed', value: content }));
      }} /></label>
    </>;
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const RealFileSelectionConfirmUndoRedoAndFormats: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory, save } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Excluded typed draft' });
    const draft = workspace.getDraft('one', 'root');
    await userEvent.click(canvas.getByRole('button', { name: 'Import library copies…' }));
    const content = serializeLibraryBackup(createCollection(memory.library().library, '__proto__', 'Imported collection'));
    await userEvent.upload(canvas.getByLabelText('Native JSON file selection fixture'),
      new File([content], 'library.json', { type: 'application/json' }));
    const preview = await canvas.findByRole('dialog', { name: 'Review library copy import' });
    expect(within(preview).getByText('2 maps, 4 nodes, 1 links, 1 collections, 0 memberships.')).toBeVisible();
    expect(memory.saveLibrary).not.toHaveBeenCalled();
    expect(canvas.getByText(/Node draft recovery is backed up|Backing up node drafts/)).toBeInTheDocument();
    await userEvent.click(within(preview).getByRole('button', { name: 'Confirm import copies' }));
    await waitFor(() => expect(workspace.getSnapshot().filePending).toBe(false));
    expect(memory.library().library.documents).toHaveLength(4);
    expect(workspace.getDraft('one', 'root')).toBe(draft);
    await userEvent.click(canvas.getByRole('button', { name: 'Undo: Import library copies' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents).toHaveLength(2);
    await userEvent.click(canvas.getByRole('button', { name: 'Redo: Import library copies' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents).toHaveLength(4);
    for (const name of ['Save library backup as…', 'Export map SVG…', 'Export map Markdown…', 'Export map PNG…']) {
      await userEvent.click(canvas.getByRole('button', { name }));
      await waitFor(() => expect(workspace.getSnapshot().filePending).toBe(false));
      expect(workspace.getSnapshot().fileError).toBeNull();
    }
    expect(save).toHaveBeenCalledTimes(4);
    const png = save.mock.calls[3]![0];
    expect(png.kind).toBe('png');
    if (png.kind !== 'png') throw new Error('Expected an actual PNG export.');
    const bytes = Uint8Array.from(atob(png.data.split(',')[1]!), (character) => character.charCodeAt(0));
    expect([...bytes.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(bytes.buffer);
    expect(view.getUint32(16)).toBe(png.width);
    expect(view.getUint32(20)).toBe(png.height);
    expect(png.width * png.height).toBeLessThanOrEqual(16_000_000);
    expect(JSON.stringify(save.mock.calls)).not.toContain('Excluded typed draft');
    expect(memory.generate).not.toHaveBeenCalled();
    await workspace.flushDraftRecovery();
  },
};

export const ExplicitCancelNoWrite: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Import library copies…' }));
    await userEvent.upload(canvas.getByLabelText('Native JSON file selection fixture'),
      new File([serializeLibraryBackup(memory.library().library)], 'library.json', { type: 'application/json' }));
    const dialog = await canvas.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel import' }));
    expect(canvas.queryByRole('dialog')).not.toBeInTheDocument();
    expect(memory.saveLibrary).not.toHaveBeenCalled();
    expect(workspace.getSnapshot().fileNotice).toContain('cancelled');
  },
};

export const RemoteChangeRequiresExplicitReloadAndKeepsTyping: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Keep typed recovery intent' });
    const draft = workspace.getDraft('one', 'root');
    await userEvent.click(canvas.getByRole('button', { name: 'Import library copies…' }));
    await userEvent.upload(canvas.getByLabelText('Native JSON file selection fixture'),
      new File([serializeLibraryBackup(memory.library().library)], 'library.json', { type: 'application/json' }));
    const preview = await canvas.findByRole('dialog');
    memory.remoteLibrary(editNode(memory.library().library, 'one', 'root', { text: 'Other window saved fields' }));
    await userEvent.click(within(preview).getByRole('button', { name: 'Confirm import copies' }));
    await waitFor(() => expect(workspace.getSnapshot().storageConflict).toBe(true));
    expect(memory.saveLibrary).not.toHaveBeenCalled();
    expect(workspace.getDraft('one', 'root')).toBe(draft);
    expect(workspace.currentDocument()?.map.nodes[0]?.text).toBe('First world');
    await userEvent.click(canvas.getByRole('button', { name: 'Reload saved version…' }));
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Reload saved version' }));
    await waitFor(() => expect(workspace.getSnapshot().loading).toBe(false));
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Keep typed recovery intent');
    expect(workspace.currentDocument()?.map.nodes[0]?.text).toBe('Other window saved fields');
    await workspace.flushDraftRecovery();
    expect(memory.recovery().entries[0]?.draft.fields.text).toBe('Keep typed recovery intent');
  },
};

export const CorruptFileAndSaveCancellationAreNotSuccess: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory, save } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Import library copies…' }));
    await userEvent.upload(canvas.getByLabelText('Native JSON file selection fixture'),
      new File(['{"unsupported":true}'], 'broken.json', { type: 'application/json' }));
    await waitFor(() => expect(workspace.getSnapshot().fileError).toContain('Invalid'));
    expect(canvas.queryByRole('dialog')).not.toBeInTheDocument();
    expect(memory.saveLibrary).not.toHaveBeenCalled();
    save.mockResolvedValueOnce({ status: 'cancelled' });
    await userEvent.click(canvas.getByRole('button', { name: 'Save library backup as…' }));
    await waitFor(() => expect(workspace.getSnapshot().fileNotice).toContain('cancelled'));
    expect(canvas.getByText('Export cancelled. No file was saved.')).toBeVisible();
  },
};

export const LibraryControlsAndNativeOpenCancellation: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, selection } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'All maps' }));
    expect(canvas.getByRole('toolbar', { name: 'Library files' })).toBeVisible();
    expect(canvas.queryByRole('button', { name: 'Export map PNG…' })).not.toBeInTheDocument();
    selection.resolve({ status: 'cancelled' });
    await userEvent.click(canvas.getByRole('button', { name: 'Import library copies…' }));
    await waitFor(() => expect(workspace.getSnapshot().fileNotice).toContain('cancelled'));
  },
};

export const MaliciousSavedFieldsStayTextInRealImage: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory, save } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    const malicious = '<image href="https://malicious.invalid/x"/><script>alert(1)</script> 😀';
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields,
      text: malicious, description: 'Full description not clipped', instructions: '**instructions** [unsafe](https://malicious.invalid)' });
    workspace.applyDraft('one', 'root'); await workspace.save();
    const saved = memory.library().library;
    const svg = exportMapSvg(saved, 'one');
    const parsed = new DOMParser().parseFromString(svg.content, 'image/svg+xml');
    expect(parsed.querySelector('parsererror, script, image, foreignObject')).toBeNull();
    expect(parsed.documentElement.textContent).toContain('<image href=');
    expect(parsed.documentElement.textContent).toContain('Full description not clipped');
    expect(exportMapMarkdown(saved, 'one')).toContain('\\[unsafe\\]\\(https://malicious');
    await userEvent.click(canvas.getByRole('button', { name: 'Export map PNG…' }));
    await waitFor(() => expect(workspace.getSnapshot().filePending).toBe(false));
    expect(workspace.getSnapshot().fileError).toBeNull();
    const png = save.mock.calls[0]![0];
    if (png.kind !== 'png') throw new Error('Expected PNG output.');
    expect(png.data).toMatch(/^data:image\/png;base64,/);
    // A long legal saved field must fail rather than produce a clipped full-map image.
    memory.remoteLibrary(editNode(saved, 'one', 'root', { description: 'x'.repeat(50_000) }));
    await workspace.reloadSaved();
    await userEvent.click(canvas.getByRole('button', { name: 'Export map PNG…' }));
    await waitFor(() => expect(workspace.getSnapshot().fileError).toContain('oversized'));
    expect(save).toHaveBeenCalledTimes(1);
  },
};
