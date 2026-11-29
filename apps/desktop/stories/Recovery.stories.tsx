import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { editNode, removeMap } from '@temivo/core';
import { WorkspaceView } from '../src/renderer/src/app/WorkspaceView';
import { createNodeDraft } from '../src/renderer/src/entities/map';
import type { RecoveryEntry } from '../src/shared/desktop-api';
import { deferred, libraryFixture, settingsFixture, workspaceFixture } from './fixtures';

type Fixture = Awaited<ReturnType<typeof workspaceFixture>>;

function recoveredEntry(): RecoveryEntry {
  const document = libraryFixture().documents[0]!;
  return { mapId: 'one', nodeId: 'root', draft: createNodeDraft(document, 'root') };
}

const staleFixture = () => workspaceFixture(
  editNode(libraryFixture(), 'one', 'root', { text: 'Changed saved fields', description: 'Changed description' }),
  [recoveredEntry()],
);

const meta = {
  title: 'Workspace/Durable draft recovery',
  loaders: [async () => ({ fixture: await staleFixture() })],
  render: (_args, { loaded }) => {
    const { workspace } = loaded['fixture'] as Fixture;
    return <WorkspaceView workspace={workspace} settings={settingsFixture()} aiReady={false} />;
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const CompareAndApply: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: /^Node details/ }));
    expect(canvas.getByLabelText('Node text')).toHaveValue('First world');
    expect(canvas.getByText(/Saved content changed while you were editing/)).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Apply my draft…' }));
    const dialog = within(canvas.getByRole('dialog', { name: 'Apply your draft over changed fields?' }));
    expect(dialog.getByText('Changed saved fields')).toBeVisible();
    expect(dialog.getByText('First world')).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(memory.saveLibrary).not.toHaveBeenCalled();
    expect(workspace.getDraft('one', 'root')?.base).toBe(recoveredEntry().draft.base);
    await userEvent.click(canvas.getByRole('button', { name: 'Apply my draft…' }));
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Apply my draft' }));
    await waitFor(() => expect(memory.library().library.documents[0]?.map.nodes[0]?.text).toBe('First world'));
    await waitFor(() => expect(workspace.getSnapshot().recovery.status).toBe('backed-up'));
    expect(memory.recovery().entries).toEqual([]);
    expect(memory.generate).not.toHaveBeenCalled();
    expect(canvas.getByRole('button', { name: 'Apply changes' })).toBeDisabled();
  },
};

export const FailedResetRetainsCopyableFields: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    memory.saveDrafts.mockResolvedValueOnce({ ok: false, error: { code: 'STORAGE_ERROR', message: 'Fixture checkpoint write failed.' } });
    await userEvent.click(await canvas.findByRole('button', { name: /^Node details/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'Reset draft…' }));
    const dialog = within(canvas.getByRole('dialog', { name: 'Reset this node draft?' }));
    expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.click(dialog.getByRole('button', { name: 'Reset draft' }));
    await userEvent.click(await canvas.findByText('Draft removal not yet backed up: First world'));
    expect(canvas.getByLabelText('Previous node text')).toHaveValue('First world');
    expect(canvas.getByLabelText('Previous description')).toHaveValue('Original description');
    expect(canvas.getByLabelText('Previous AI instructions')).toHaveValue('Original instructions');
    expect(canvas.getByLabelText('Node text')).toHaveValue('Changed saved fields');
    expect(memory.recovery().entries[0]?.draft).toEqual(recoveredEntry().draft);
    expect(workspace.hasUnbackedDrafts()).toBe(true);
    expect(memory.saveLibrary).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry draft backup' }));
    await waitFor(() => expect(workspace.getSnapshot().recovery.status).toBe('backed-up'));
    expect(memory.recovery().entries).toEqual([]);
    expect(canvas.queryByText(/Draft removal not yet backed up/)).not.toBeInTheDocument();
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Changed saved fields');
  },
};

export const OrphanDiscardRequiresConfirmationAndAcknowledgment: Story = {
  loaders: [async () => ({ fixture: await workspaceFixture(removeMap(libraryFixture(), 'one'), [recoveredEntry()]) })],
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText('Unapplied node drafts (1)'));
    expect(canvas.getByLabelText('Node text')).toHaveValue('First world');
    expect(canvas.getByText(/original map or node is no longer present/)).toBeVisible();
    await userEvent.click(canvas.getByText('Original baseline and comparison'));
    expect(canvas.getByLabelText('Comparison fingerprint')).toHaveValue(recoveredEntry().draft.base);
    await userEvent.click(canvas.getByRole('button', { name: 'Discard draft…' }));
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(canvas.queryByRole('dialog')).not.toBeInTheDocument();
    expect(memory.saveDrafts).not.toHaveBeenCalled();
    memory.saveDrafts.mockResolvedValueOnce({ ok: false, error: { code: 'STORAGE_ERROR', message: 'Fixture removal failed.' } });
    await userEvent.click(canvas.getByRole('button', { name: 'Discard draft…' }));
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Discard draft' }));
    await userEvent.click(await canvas.findByText('Draft removal not yet backed up: First world'));
    expect(canvas.getByLabelText('Previous node text')).toHaveValue('First world');
    expect(workspace.getDraft('one', 'root')).toBeUndefined();
    expect(memory.recovery().entries).toHaveLength(1);
    expect(memory.library().library.documents.map((document) => document.map.id)).toEqual(['two']);
    await userEvent.click(canvas.getByRole('button', { name: 'Retry draft backup' }));
    await waitFor(() => expect(workspace.getSnapshot().recovery.status).toBe('backed-up'));
    expect(memory.recovery().entries).toEqual([]);
    expect(memory.saveLibrary).not.toHaveBeenCalled();
  },
};

export const LateAcknowledgmentDoesNotEraseNewTyping: Story = {
  loaders: [async () => ({ fixture: await workspaceFixture() })],
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    const first = deferred<void>();
    const second = deferred<void>();
    const save = memory.saveDrafts.getMockImplementation()!;
    memory.saveDrafts
      .mockImplementationOnce(async (entries, revision) => { await first.promise; return save(entries, revision); })
      .mockImplementationOnce(async (entries, revision) => { await second.promise; return save(entries, revision); });
    try {
      await userEvent.click(await canvas.findByRole('button', { name: /^Node details/ }));
      await userEvent.clear(canvas.getByLabelText('Node text'));
      await waitFor(() => expect(memory.saveDrafts).toHaveBeenCalledTimes(1));
      await userEvent.type(canvas.getByLabelText('Node text'), 'Newest unsaved typing');
      await userEvent.click(canvas.getByRole('button', { name: /^Hide details/ }));
      await userEvent.click(canvas.getByRole('button', { name: /^Node details/ }));
      expect(canvas.getByLabelText('Node text')).toHaveValue('Newest unsaved typing');
      first.resolve();
      await waitFor(() => expect(memory.saveDrafts).toHaveBeenCalledTimes(2));
      expect(workspace.getSnapshot().recovery.status).toBe('saving');
      expect(workspace.getDraft('one', 'root')?.fields.text).toBe('Newest unsaved typing');
      expect(memory.recovery().entries[0]?.draft.fields.text).toBe('');
      second.resolve();
      await waitFor(() => expect(workspace.getSnapshot().recovery.status).toBe('backed-up'));
      expect(memory.recovery().entries[0]?.draft.fields.text).toBe('Newest unsaved typing');
      expect(memory.saveLibrary).not.toHaveBeenCalled();
    } finally {
      first.resolve();
      second.resolve();
      await workspace.flushDraftRecovery();
    }
  },
};

export const StaleRecoveryComparisonCannotOverwriteNewerDraft: Story = {
  loaders: [async () => ({ fixture: await workspaceFixture(libraryFixture(), [{
    ...recoveredEntry(),
    draft: { ...recoveredEntry().draft, fields: { ...recoveredEntry().draft.fields, text: 'Initial recovery' } },
  }]) })],
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    memory.remoteDrafts([{
      ...recoveredEntry(),
      draft: { ...recoveredEntry().draft, fields: { ...recoveredEntry().draft.fields, text: 'Stored other-window draft' } },
    }]);
    await userEvent.click(await canvas.findByRole('button', { name: /^Node details/ }));
    await userEvent.type(canvas.getByLabelText('Node text'), ' local');
    await userEvent.click(await canvas.findByRole('button', { name: 'Retry draft backup' }));
    await userEvent.click(await canvas.findByRole('button', { name: 'Keep this window’s versions…' }));
    const fields = workspace.getDraft('one', 'root')!.fields;
    workspace.changeDraft('one', 'root', { ...fields, description: 'Newer comparison fields' });
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Keep this window’s versions' }));
    await canvas.findByText('The draft comparison changed. Review the latest versions before confirming.');
    expect(workspace.getSnapshot().recovery.status).toBe('conflict');
    expect(workspace.getDraft('one', 'root')?.fields.description).toBe('Newer comparison fields');
    expect(memory.recovery().entries[0]?.draft.fields.text).toBe('Stored other-window draft');
    await userEvent.click(canvas.getByRole('button', { name: 'Use stored versions…' }));
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Use stored versions' }));
    await waitFor(() => expect(workspace.getSnapshot().recovery.status).toBe('backed-up'));
    expect(canvas.getByLabelText('Node text')).toHaveValue('Stored other-window draft');
    expect(memory.saveLibrary).not.toHaveBeenCalled();
  },
};
