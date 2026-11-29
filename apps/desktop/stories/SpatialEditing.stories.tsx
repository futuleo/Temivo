import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { editNode } from '@temivo/core';
import { WorkspaceView } from '../src/renderer/src/app/WorkspaceView';
import { deferred, settingsFixture, workspaceFixture } from './fixtures';

type Fixture = Awaited<ReturnType<typeof workspaceFixture>>;
const meta = {
  title: 'Workspace/Faster spatial editing',
  loaders: [async () => ({ fixture: await workspaceFixture() })],
  render: (_args, { loaded }) => <WorkspaceView workspace={(loaded['fixture'] as Fixture).workspace}
    settings={settingsFixture()} aiReady />,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const InlineApplyIncludesEntireSharedDraftAndUndoRedo: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /^Node details/ }));
    const inspector = within(canvas.getByRole('complementary', { name: 'Selected node inspector' }));
    await userEvent.clear(inspector.getByLabelText('Description'));
    await userEvent.type(inspector.getByLabelText('Description'), 'Other dirty field stays');
    await userEvent.dblClick(canvas.getByRole('button', { name: /CENTRAL TOPIC.*First world/ }));
    const inline = within(canvas.getByRole('form', { name: 'Inline node editor' }));
    await userEvent.clear(inline.getByLabelText('Node text'));
    await userEvent.type(inline.getByLabelText('Node text'), 'Inline applied');
    expect(inspector.getByLabelText('Node text')).toHaveValue('Inline applied');
    expect(canvas.getByRole('button', { name: 'Hide details' })).toBeVisible();
    await userEvent.click(inline.getByRole('button', { name: 'Apply draft' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents[0]?.map.nodes[0]?.text).toBe('Inline applied');
    expect(memory.library().library.documents[0]?.nodeMetadata[0]).toMatchObject({
      description: 'Other dirty field stays', context: { instructions: 'Original instructions', depth: 2, detail: 'detailed' },
    });
    expect(memory.saveLibrary).toHaveBeenCalledTimes(1);
    await userEvent.type(inline.getByLabelText('Node text'), ' newer draft');
    const draft = workspace.getDraft('one', 'root');
    await userEvent.click(canvas.getByRole('button', { name: 'Undo: Apply node fields' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents[0]?.map.nodes[0]?.text).toBe('First world');
    expect(workspace.getDraft('one', 'root')).toEqual(draft);
    expect(inline.getByLabelText('Node text')).toHaveValue('Inline applied newer draft');
    await userEvent.click(canvas.getByRole('button', { name: 'Redo: Apply node fields' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents[0]?.map.nodes[0]?.text).toBe('Inline applied');
    await workspace.flushDraftRecovery();
    expect(memory.recovery().entries[0]?.draft).toEqual(draft);
  },
};

export const CancelBlurHideAndNavigationRetainDraft: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Edit text' }));
    const inline = within(canvas.getByRole('form', { name: 'Inline node editor' }));
    await userEvent.type(inline.getByLabelText('Node text'), ' retained');
    await userEvent.click(canvas.getByRole('heading', { name: 'First world', level: 1 }));
    expect(inline.getByLabelText('Node text')).toHaveValue('First world retained');
    await userEvent.click(inline.getByRole('button', { name: 'Cancel editing' }));
    expect(canvas.queryByRole('form', { name: 'Inline node editor' })).not.toBeInTheDocument();
    expect(workspace.getDraft('one', 'root')?.fields.text).toBe('First world retained');
    await userEvent.click(canvas.getByRole('button', { name: /^Node details/ }));
    const inspector = within(canvas.getByRole('complementary', { name: 'Selected node inspector' }));
    const input = inspector.getByLabelText('Node text');
    expect(input).toHaveValue('First world retained');
    await userEvent.click(canvas.getByRole('button', { name: /^Hide details/ }));
    expect(input.isConnected).toBe(true);
    await userEvent.click(canvas.getByRole('button', { name: 'Open world linked from Protected branch' }));
    await userEvent.click(canvas.getByRole('button', { name: '← Back a world' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Edit text' }));
    expect(within(canvas.getByRole('form', { name: 'Inline node editor' })).getByLabelText('Node text')).toHaveValue('First world retained');
    await workspace.flushDraftRecovery();
    expect(memory.recovery().entries[0]?.draft.fields.text).toBe('First world retained');
    expect(memory.saveLibrary).not.toHaveBeenCalled();
  },
};

export const TypingAfterApplyAndLateAcknowledgmentSurvivesNavigation: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    const gate = deferred<void>();
    const original = memory.saveLibrary.getMockImplementation()!;
    memory.saveLibrary.mockImplementationOnce(async (library, revision) => { await gate.promise; return original(library, revision); });
    await userEvent.click(canvas.getByRole('button', { name: 'Edit text' }));
    const inline = within(canvas.getByRole('form', { name: 'Inline node editor' }));
    await userEvent.clear(inline.getByLabelText('Node text'));
    await userEvent.type(inline.getByLabelText('Node text'), 'Applied pending');
    await userEvent.click(inline.getByRole('button', { name: 'Apply draft' }));
    try {
      await userEvent.clear(inline.getByLabelText('Node text'));
      await userEvent.type(inline.getByLabelText('Node text'), 'Newest pending typing');
      await userEvent.click(canvas.getByRole('button', { name: 'Open world linked from Protected branch' }));
      expect(workspace.currentDocument()?.map.id).toBe('two');
    } finally { gate.resolve(); }
    await workspace.save();
    await userEvent.click(canvas.getByRole('button', { name: '← Back a world' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Edit text' }));
    expect(within(canvas.getByRole('form', { name: 'Inline node editor' })).getByLabelText('Node text')).toHaveValue('Newest pending typing');
    expect(memory.library().library.documents[0]?.map.nodes[0]?.text).toBe('Applied pending');
    await workspace.flushDraftRecovery();
    expect(memory.recovery().entries[0]?.draft.fields.text).toBe('Newest pending typing');
  },
};

export const StaleInlineComparisonRejectsNewerTypingThenAllowsExplicitReview: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Local version' });
    memory.remoteLibrary(editNode(memory.library().library, 'one', 'root', { text: 'Remote version' }));
    await workspace.reloadSaved();
    await userEvent.click(canvas.getByRole('button', { name: 'Edit text' }));
    const inline = within(canvas.getByRole('form', { name: 'Inline node editor' }));
    await userEvent.click(inline.getByRole('button', { name: 'Review & apply…' }));
    const dialog = within(canvas.getByRole('dialog'));
    expect(dialog.getByText('Local version')).toBeVisible();
    expect(dialog.getByText('Remote version')).toBeVisible();
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, text: 'Typing after comparison' });
    await userEvent.click(dialog.getByRole('button', { name: 'Apply my draft' }));
    expect(memory.saveLibrary).not.toHaveBeenCalled();
    expect(workspace.getSnapshot().error).toContain('comparison changed');
    expect(inline.getByLabelText('Node text')).toHaveValue('Typing after comparison');
    await userEvent.click(inline.getByRole('button', { name: 'Review & apply…' }));
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Apply my draft' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents[0]?.map.nodes[0]?.text).toBe('Typing after comparison');
    await workspace.flushDraftRecovery();
  },
};

export const QuickChildSiblingSelectVisibleAndKeepLinkedWorldIndependent: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /LEVEL 1.*Protected branch/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'Collapse 1 branches of Protected branch' }));
    await userEvent.click(canvas.getByRole('button', { name: '+ Child' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    let inline = within(canvas.getByRole('form', { name: 'Inline node editor' }));
    const child = workspace.getSnapshot().selectedNodes.get('one')!;
    expect(canvasElement.querySelector(`[data-canvas-node="${child}"]`)).not.toBeNull();
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === child)?.parentId).toBe('branch');
    await userEvent.type(inline.getByLabelText('Node text'), 'Quick child intent');
    await userEvent.click(canvas.getByRole('button', { name: '+ Sibling' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    const sibling = workspace.getSnapshot().selectedNodes.get('one')!;
    expect(sibling).not.toBe(child);
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.id === sibling)?.parentId).toBe('branch');
    inline = within(canvas.getByRole('form', { name: 'Inline node editor' }));
    expect(inline.getByLabelText('Node text')).toHaveValue('');
    expect(workspace.getDraft('one', child)?.fields.text).toBe('Quick child intent');
    expect(memory.library().library.documents[1]?.map.title).toBe('Second world');
    expect(memory.library().library.links).toEqual([{ sourceMapId: 'one', sourceNodeId: 'branch', targetMapId: 'two' }]);
    await workspace.flushDraftRecovery();
  },
};

export const InlineValidationAndFailedSaveKeepExactDraftAndRecovery: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    const original = workspace.getDraft('one', 'root')!;
    workspace.changeDraft('one', 'root', { ...original.fields, text: 'Keep whole draft', depth: '0', description: 'Unapplied description' });
    await userEvent.click(canvas.getByRole('button', { name: 'Edit text' }));
    const inline = within(canvas.getByRole('form', { name: 'Inline node editor' }));
    await userEvent.click(inline.getByRole('button', { name: 'Apply draft' }));
    expect(workspace.getSnapshot().error).toContain('depth');
    expect(memory.saveLibrary).not.toHaveBeenCalled();
    expect(workspace.getDraft('one', 'root')!.original).toEqual(original.original);
    expect(inline.getByLabelText('Node text')).toHaveValue('Keep whole draft');
    workspace.changeDraft('one', 'root', { ...workspace.getDraft('one', 'root')!.fields, depth: '2' });
    memory.saveLibrary.mockResolvedValueOnce({ ok: false, error: { code: 'STORAGE_ERROR', message: 'Fixture save failed' } });
    memory.saveDrafts.mockResolvedValueOnce({ ok: false, error: { code: 'STORAGE_ERROR', message: 'Fixture checkpoint failed' } });
    await userEvent.click(inline.getByRole('button', { name: 'Apply draft' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    await userEvent.type(inline.getByLabelText('Node text'), ' newer typing');
    expect(canvas.getByText(/Fixture save failed/)).toBeVisible();
    expect(workspace.getDraft('one', 'root')!.fields.text).toBe('Keep whole draft newer typing');
    await userEvent.click(inline.getByRole('button', { name: 'Cancel editing' }));
    expect(workspace.getDraft('one', 'root')!.fields.description).toBe('Unapplied description');
    await workspace.save();
    await workspace.retryDraftRecovery();
    await workspace.flushDraftRecovery();
    expect(memory.recovery().entries[0]?.draft.fields.text).toBe('Keep whole draft newer typing');
    expect(memory.library().library.documents[0]?.map.nodes[0]?.text).toBe('Keep whole draft');
  },
};
