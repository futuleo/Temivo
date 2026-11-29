import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { WorkspaceView } from '../src/renderer/src/app/WorkspaceView';
import { createNodeDraft } from '../src/renderer/src/entities/map';
import { settingsFixture, workspaceFixture } from './fixtures';

type Fixture = Awaited<ReturnType<typeof workspaceFixture>>;
const meta = {
  title: 'Workspace/Safe session history',
  loaders: [async () => ({ fixture: await workspaceFixture() })],
  render: (_args, { loaded }) => <WorkspaceView workspace={(loaded['fixture'] as Fixture).workspace}
    settings={settingsFixture()} aiReady />,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function discardedOrphanRestoration(kind: 'node' | 'map'): Story {
  return {
    loaders: [async () => {
      const fixture = await workspaceFixture();
      const { workspace } = fixture;
      workspace.changeDraft('one', 'root', {
        ...workspace.getDraft('one', 'root')!.fields, text: 'Explicitly discarded orphan intent',
      });
      if (kind === 'map') workspace.deleteMap('one');
      else workspace.deleteNode('one', 'root');
      await workspace.save();
      await workspace.flushDraftRecovery();
      return { fixture };
    }],
    play: async ({ canvasElement, loaded }) => {
      const { workspace, memory } = loaded['fixture'] as Fixture;
      const canvas = within(canvasElement);
      await userEvent.click(canvas.getByText('Unapplied node drafts (1)'));
      await userEvent.click(canvas.getByRole('button', { name: 'Discard draft…' }));
      await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Discard draft' }));
      await workspace.flushDraftRecovery();
      expect(memory.recovery().entries).toEqual([]);
      expect(workspace.getDraft('one', 'root')).toBeUndefined();
      const label = kind === 'map' ? 'Delete map' : 'Delete subtree';
      let previousNodeId = 'root';
      for (let cycle = 0; cycle < 2; cycle += 1) {
        await userEvent.click(canvas.getByRole('button', { name: `Undo: ${label}` }));
        await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
        const document = workspace.currentDocument()!;
        const nodeId = workspace.getSnapshot().selectedNodes.get(document.map.id)!;
        expect(nodeId).not.toBe(previousNodeId);
        previousNodeId = nodeId;
        const details = canvas.queryByRole('button', { name: /^Node details/ });
        if (details) await userEvent.click(details);
        const editor = within(canvas.getByRole('complementary', { name: 'Selected node inspector' }));
        expect(editor.getByLabelText('Node text')).toHaveValue('First world');
        expect(editor.getByLabelText('Node text')).toBeEnabled();
        expect(editor.getByLabelText('Description')).toHaveValue('Original description');
        expect(editor.getByLabelText('AI instructions')).toHaveValue('Original instructions');
        expect(editor.getByLabelText('Branch depth')).toHaveValue(2);
        expect(editor.getByLabelText('Detail')).toHaveValue('detailed');
        expect(editor.getByRole('button', { name: 'Generate / refresh' })).toBeEnabled();
        expect(editor.getByRole('button', { name: '+ Create a world from this node' })).toBeEnabled();
        expect(workspace.getDraft(document.map.id, nodeId)).toEqual(createNodeDraft(document, nodeId));
        await workspace.flushDraftRecovery();
        expect(memory.recovery().entries).toEqual([]);
        expect(canvas.queryByText('Explicitly discarded orphan intent')).not.toBeInTheDocument();
        if (cycle === 0) {
          await userEvent.click(canvas.getByRole('button', { name: `Redo: ${label}` }));
          await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
        } else {
          await userEvent.clear(editor.getByLabelText('Node text'));
          await userEvent.type(editor.getByLabelText('Node text'), 'Fresh explicit edit');
          await userEvent.click(editor.getByRole('button', { name: 'Apply changes' }));
          await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
          expect(memory.library().library.documents.find((item) => item.map.id === document.map.id)
            ?.map.nodes.find((node) => node.id === nodeId)?.text).toBe('Fresh explicit edit');
          await workspace.flushDraftRecovery();
          expect(memory.recovery().entries).toEqual([]);
        }
      }
    },
  };
}

export const DiscardedOrphanNodeUndoOpensCleanDetails: Story = discardedOrphanRestoration('node');
export const DiscardedOrphanMapUndoOpensCleanDetails: Story = discardedOrphanRestoration('map');

export const AppliedFieldsUndoRedoPreservesNewerTyping: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    expect(canvas.getByRole('toolbar', { name: 'Session history' })).toBeVisible();
    expect(canvas.getByRole('button', { name: /^Undo$/ })).toBeDisabled();
    expect(canvas.getByRole('button', { name: /^Redo$/ })).toBeDisabled();
    await userEvent.click(canvas.getByRole('button', { name: /^Node details/ }));
    const editor = within(canvas.getByRole('complementary', { name: 'Selected node inspector' }));
    await userEvent.clear(editor.getByLabelText('Node text'));
    await userEvent.type(editor.getByLabelText('Node text'), 'Applied B');
    await userEvent.click(editor.getByRole('button', { name: 'Apply changes' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    await userEvent.clear(editor.getByLabelText('Node text'));
    await userEvent.type(editor.getByLabelText('Node text'), 'Newest unapplied C');
    const draft = workspace.getDraft('one', 'root');
    await userEvent.click(canvas.getByRole('button', { name: 'Undo: Apply node fields' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents[0]?.map.nodes[0]?.text).toBe('First world');
    expect(editor.getByLabelText('Node text')).toHaveValue('Newest unapplied C');
    expect(workspace.getDraft('one', 'root')).toEqual(draft);
    await userEvent.click(canvas.getByRole('button', { name: 'Redo: Apply node fields' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents[0]?.map.nodes[0]?.text).toBe('Applied B');
    expect(editor.getByLabelText('Node text')).toHaveValue('Newest unapplied C');
    await workspace.flushDraftRecovery();
    expect(memory.recovery().entries[0]?.draft).toEqual(draft);
  },
};

export const DeletedSubtreeRestoresDraftSelectionAndIndependentDoorway: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /LEVEL 1.*Protected branch/ }));
    await userEvent.click(canvas.getByRole('button', { name: /^Node details/ }));
    const editor = within(canvas.getByRole('complementary', { name: 'Selected node inspector' }));
    await userEvent.clear(editor.getByLabelText('Node text'));
    await userEvent.type(editor.getByLabelText('Node text'), 'Keep draft on deleted branch');
    const draft = workspace.getDraft('one', 'branch');
    await userEvent.click(editor.getByRole('button', { name: 'Delete subtree…' }));
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Delete subtree' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents[0]?.map.nodes).toHaveLength(1);
    await userEvent.click(canvas.getByRole('button', { name: 'Undo: Delete subtree' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    const branch = workspace.currentDocument()!.map.nodes.find((node) => node.text === 'Protected branch')!;
    expect(branch.id).not.toBe('branch');
    expect(workspace.getSnapshot().selectedNodes.get('one')).toBe(branch.id);
    expect(editor.getByLabelText('Node text')).toHaveValue('Keep draft on deleted branch');
    expect(workspace.getDraft('one', branch.id)).toEqual(draft);
    expect(workspace.getDraft('one', 'branch')).toEqual(draft);
    await userEvent.click(canvas.getByRole('button', { name: 'Open world linked from Protected branch' }));
    await canvas.findByRole('heading', { name: 'Second world', level: 1 });
    await userEvent.click(canvas.getByRole('button', { name: '← Back a world' }));
    expect(workspace.getSnapshot().selectedNodes.get('one')).toBe(branch.id);
    await userEvent.click(canvas.getByRole('button', { name: 'Redo: Delete subtree' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents[0]?.retiredNodeIds).toContain(branch.id);
    expect(memory.library().library.documents[1]?.map.title).toBe('Second world');
    await workspace.flushDraftRecovery();
    expect(memory.recovery().entries.map((entry) => entry.draft)).toEqual([draft, draft]);
  },
};

export const ExplicitAIProposalUndoRedoDoesNotResurrectReview: Story = {
  loaders: [async () => {
    const fixture = await workspaceFixture();
    await fixture.workspace.generate('one', 'root', 'refresh');
    return { fixture };
  }],
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    const review = within(canvas.getByRole('region', { name: 'AI change proposals' }));
    await userEvent.click(review.getByRole('checkbox', { name: 'Protected branch' }));
    await userEvent.click(review.getByRole('button', { name: 'Apply 1 selected…' }));
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Apply selected proposals' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    await userEvent.click(canvas.getByRole('button', { name: 'Undo: Apply selected AI proposals' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents[0]?.map.nodes.find((node) => node.id === 'branch')?.text).toBe('Protected branch');
    expect(canvas.queryByRole('region', { name: 'AI change proposals' })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: 'Redo: Apply selected AI proposals' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents[0]?.map.nodes.find((node) => node.id === 'branch')?.text).toBe('Suggested branch');
    expect(canvas.queryByRole('region', { name: 'AI change proposals' })).not.toBeInTheDocument();
    expect(memory.generate).toHaveBeenCalledTimes(1);
    await workspace.flushDraftRecovery();
  },
};

export const DeletedMapRestoresLibraryWithFreshIdentity: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'All maps' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Delete First world' }));
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Delete map' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    await userEvent.click(canvas.getByRole('button', { name: 'Undo: Delete map' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(canvas.getByRole('button', { name: 'Delete First world' })).toBeVisible();
    const first = memory.library().library.documents.find((document) => document.map.title === 'First world')!;
    expect(first.map.id).not.toBe('one');
    expect(memory.library().library.retiredMapIds).toContain('one');
    await userEvent.click(canvas.getByRole('button', { name: 'Redo: Delete map' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(canvas.queryByRole('button', { name: 'Delete First world' })).not.toBeInTheDocument();
    expect(memory.library().library.documents[0]?.map.title).toBe('Second world');
    await workspace.flushDraftRecovery();
  },
};
