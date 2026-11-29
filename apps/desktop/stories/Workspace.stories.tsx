import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { editNode } from '@temivo/core';
import type { GenerationChange } from '@temivo/core';
import { WorkspaceView } from '../src/renderer/src/app/WorkspaceView';
import { deferred, settingsFixture, workspaceFixture } from './fixtures';
import type { DesktopResult } from '../src/shared/desktop-api';

type Fixture = Awaited<ReturnType<typeof workspaceFixture>>;

const meta = {
  title: 'Workspace/Editing and proposals',
  args: { aiReady: true },
  loaders: [async () => ({ fixture: await workspaceFixture() })],
  render: (args, { loaded }) => {
    const { workspace } = loaded['fixture'] as Fixture;
    return <WorkspaceView workspace={workspace} settings={settingsFixture()} aiReady={args.aiReady} />;
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const ProviderSetupRemainsOptionalForLocalEditing: Story = {
  args: { aiReady: false },
  play: async ({ canvasElement, loaded }) => {
    const { memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: /^Node details/ }));
    expect(canvas.getByRole('button', { name: 'Generate / refresh' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('button', { name: 'Open settings' }));
    await canvas.findByRole('heading', { name: 'AI connection' });
    expect(memory.generate).not.toHaveBeenCalled();
    expect(memory.saveLibrary).not.toHaveBeenCalled();
  },
};

export const CancelIgnoresLateProviderResultThenAllowsNewGeneration: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { memory, workspace } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    const gate = deferred<DesktopResult<readonly GenerationChange[]>>();
    memory.generate.mockImplementationOnce(() => gate.promise);
    try {
      await userEvent.click(await canvas.findByRole('button', { name: /^Node details/ }));
      await userEvent.click(canvas.getByRole('button', { name: 'Expand missing' }));
      await waitFor(() => expect(memory.generate).toHaveBeenCalledTimes(1));
      expect(canvas.getByRole('button', { name: 'Generating…' })).toBeDisabled();
      await userEvent.click(canvas.getByRole('button', { name: 'Cancel generation' }));
      expect(memory.cancel).toHaveBeenCalledTimes(1);
      gate.resolve({ ok: true, value: [{ kind: 'upsert', nodeId: 'late', parentId: 'root', text: 'Must be ignored', description: '' }] });
      await waitFor(() => expect(workspace.getSnapshot().generation).toBeNull());
      expect(workspace.currentDocument()?.map.nodes.some((node) => node.id === 'late')).toBe(false);
      await userEvent.click(canvas.getByRole('button', { name: 'Generate / refresh' }));
      await canvas.findByRole('region', { name: 'AI change proposals' });
      expect(memory.generate).toHaveBeenCalledTimes(2);
      expect(workspace.currentDocument()?.map.nodes.some((node) => node.id === 'late')).toBe(false);
      await userEvent.click(canvas.getByRole('button', { name: 'Keep my content / dismiss' }));
    } finally { gate.resolve({ ok: true, value: [] }); }
  },
};

export const StorageConflictReloadKeepsLatestNodeDraft: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    memory.remoteLibrary(editNode(memory.library().library, 'one', 'root', { text: 'Other window saved this' }));
    await userEvent.click(await canvas.findByRole('button', { name: /^Node details/ }));
    await userEvent.clear(canvas.getByLabelText('Node text'));
    await userEvent.type(canvas.getByLabelText('Node text'), 'Applied locally before conflict');
    await userEvent.click(canvas.getByRole('button', { name: 'Apply changes' }));
    await canvas.findByRole('button', { name: 'Reload saved version…' });
    await userEvent.clear(canvas.getByLabelText('Node text'));
    await userEvent.type(canvas.getByLabelText('Node text'), 'Typed after conflict');
    expect(canvas.getByRole('button', { name: 'Apply changes' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('button', { name: 'Reload saved version…' }));
    const dialog = within(canvas.getByRole('dialog', { name: 'Reload the saved library?' }));
    expect(dialog.getByText(/Unsaved map titles, deletions, links, collection and hierarchy changes will be discarded/)).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'Reload saved version' }));
    await waitFor(() => expect(workspace.getSnapshot().loading).toBe(false));
    expect(workspace.getSnapshot()).toMatchObject({ storageConflict: false, dirty: false });
    expect(canvas.getByLabelText('Node text')).toHaveValue('Typed after conflict');
    expect(canvas.getByRole('button', { name: 'Apply my draft…' })).toBeEnabled();
    expect(memory.library().library.documents[0]?.map.nodes[0]?.text).toBe('Other window saved this');
    expect(memory.saveLibrary).toHaveBeenCalledTimes(1);
    await workspace.flushDraftRecovery();
    expect(memory.recovery().entries[0]?.draft.fields.text).toBe('Typed after conflict');
  },
};

export const CreateLinkedWorldFromEditorKeepsSourceIndependent: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: /^Node details/ }));
    await userEvent.click(canvas.getByRole('button', { name: '+ Create a world from this node' }));
    const dialog = within(canvas.getByRole('dialog', { name: 'Create a linked world' }));
    expect(dialog.getByLabelText('Central word or phrase')).toHaveValue('First world');
    await userEvent.clear(dialog.getByLabelText('Central word or phrase'));
    await userEvent.type(dialog.getByLabelText('Central word or phrase'), 'Independent new world');
    await userEvent.click(dialog.getByRole('checkbox', { name: 'Generate initial branches with my AI provider' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Create map' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    await canvas.findByRole('heading', { name: 'Independent new world', level: 1 });
    expect(memory.library().library.documents[0]?.map.nodes[0]?.text).toBe('First world');
    expect(memory.library().library.documents).toHaveLength(3);
    expect(workspace.getSnapshot().path?.steps).toEqual([
      { mapId: 'one', viaNodeId: null }, { mapId: 'fixture-1', viaNodeId: 'root' },
    ]);
    expect(memory.generate).not.toHaveBeenCalled();
  },
};

export const DraftsSurviveHideSelectionAndWorldNavigation: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: /^Node details/ }));
    const textarea = canvas.getByLabelText('Node text');
    await userEvent.clear(textarea);
    await userEvent.type(textarea, 'Typed but not applied');
    await userEvent.clear(canvas.getByLabelText('Description'));
    await userEvent.type(canvas.getByLabelText('Description'), 'Keep description');
    await userEvent.clear(canvas.getByLabelText('AI instructions'));
    await userEvent.type(canvas.getByLabelText('AI instructions'), 'Keep instructions');
    await userEvent.selectOptions(canvas.getByLabelText('Detail'), 'brief');
    await userEvent.clear(canvas.getByLabelText('Branch depth'));
    await userEvent.type(canvas.getByLabelText('Branch depth'), '3');
    expect(canvas.getByRole('button', { name: 'Generate / refresh' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('button', { name: 'Close node details' }));
    expect(canvas.getByRole('button', { name: /^Node details/ })).toHaveFocus();
    expect(textarea).toBeInTheDocument();
    expect(textarea).not.toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /^Node details/ }));
    expect(canvas.getByLabelText('Node text')).toBe(textarea);
    await userEvent.click(canvas.getByRole('button', { name: /LEVEL 1.*Protected branch/ }));
    expect(canvas.getByLabelText('Node text')).toHaveValue('Protected branch');
    await userEvent.click(canvas.getByRole('button', { name: 'Open world linked from Protected branch' }));
    await canvas.findByRole('heading', { name: 'Second world', level: 1 });
    await userEvent.click(canvas.getByRole('button', { name: '← Back a world' }));
    await userEvent.click(canvas.getByRole('button', { name: /CENTRAL TOPIC.*First world/ }));
    await userEvent.click(canvas.getByRole('button', { name: /^Node details/ }));
    expect(canvas.getByLabelText('Node text')).toHaveValue('Typed but not applied');
    expect(canvas.getByLabelText('Description')).toHaveValue('Keep description');
    expect(canvas.getByLabelText('AI instructions')).toHaveValue('Keep instructions');
    expect(canvas.getByLabelText('Detail')).toHaveValue('brief');
    expect(canvas.getByLabelText('Branch depth')).toHaveValue(3);
    await userEvent.click(canvas.getByRole('button', { name: 'All maps' }));
    await userEvent.click(canvas.getByText('Unapplied node drafts (1)'));
    await userEvent.click(canvas.getByRole('button', { name: 'Continue editing' }));
    await userEvent.click(canvas.getByRole('button', { name: /^Node details/ }));
    expect(canvas.getByLabelText('Node text')).toHaveValue('Typed but not applied');
    await workspace.flushDraftRecovery();
    expect(memory.saveLibrary).not.toHaveBeenCalled();
    expect(memory.library().library.documents[0]?.map.nodes[0]?.text).toBe('First world');
    expect(memory.recovery().entries[0]?.draft.fields.text).toBe('Typed but not applied');
  },
};

export const CardControlsDoNotSelectOrDeleteNodes: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Collapse 1 branches of Protected branch' }));
    expect(canvas.queryByRole('button', { name: /Saved leaf/ })).not.toBeInTheDocument();
    expect(workspace.getSnapshot().selectedNodes.get('one')).toBe('root');
    await userEvent.click(canvas.getByRole('button', { name: 'Expand 1 branches of Protected branch' }));
    expect(canvas.getByRole('button', { name: /Saved leaf/ })).toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: 'Open world linked from Protected branch' }));
    await canvas.findByRole('heading', { name: 'Second world', level: 1 });
    expect(workspace.getSnapshot().path?.steps).toEqual([
      { mapId: 'one', viaNodeId: null }, { mapId: 'two', viaNodeId: 'branch' },
    ]);
    expect(memory.library().library.documents[0]?.map.nodes).toHaveLength(3);
    expect(memory.saveLibrary).not.toHaveBeenCalled();
  },
};

export const ProposalSelectionAndApprovalAreExplicit: Story = {
  loaders: [async () => {
    const fixture = await workspaceFixture();
    await fixture.workspace.generate('one', 'root', 'refresh');
    return { fixture };
  }],
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    const review = within(await canvas.findByRole('region', { name: 'AI change proposals' }));
    expect(review.getByRole('button', { name: 'Apply 0 selected…' })).toBeDisabled();
    expect(review.getByText('Suggested description')).toBeVisible();
    const choice = review.getByRole('checkbox', { name: 'Protected branch' });
    await userEvent.click(choice);
    await userEvent.click(choice);
    expect(review.getByRole('button', { name: 'Apply 0 selected…' })).toBeDisabled();
    await userEvent.click(choice);
    await userEvent.click(review.getByRole('button', { name: 'Apply 1 selected…' }));
    const savedBefore = memory.library();
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(memory.library()).toBe(savedBefore);
    await userEvent.click(review.getByRole('button', { name: 'Apply 1 selected…' }));
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Apply selected proposals' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents[0]?.map.nodes.find((node) => node.id === 'branch')?.text).toBe('Suggested branch');
    expect(memory.library().library.documents[1]?.map.title).toBe('Second world');
    expect(canvas.queryByRole('region', { name: 'AI change proposals' })).not.toBeInTheDocument();
  },
};

export const StaleProposalsCannotBeApproved: Story = {
  loaders: ProposalSelectionAndApprovalAreExplicit.loaders,
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    const review = within(await canvas.findByRole('region', { name: 'AI change proposals' }));
    await userEvent.click(review.getByRole('checkbox', { name: 'Protected branch' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Rename…' }));
    const dialog = within(canvas.getByRole('dialog', { name: 'Rename map' }));
    await userEvent.clear(dialog.getByLabelText('Map title'));
    await userEvent.type(dialog.getByLabelText('Map title'), 'Renamed during review');
    await userEvent.click(dialog.getByRole('button', { name: 'Rename map' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(review.getByRole('checkbox', { name: 'Protected branch' })).toBeDisabled();
    expect(review.getByRole('button', { name: 'Apply 1 selected…' })).toBeDisabled();
    expect(review.getByText(/Content has changed since these proposals/)).toBeVisible();
    await userEvent.click(review.getByRole('button', { name: 'Keep my content / dismiss' }));
    expect(workspace.getSnapshot().proposals.size).toBe(0);
    expect(memory.library().library.documents[0]?.map.nodes.find((node) => node.id === 'branch')?.text).toBe('Protected branch');
  },
};

export const StructuralDialogsAndWorldDetachKeepIndependentMaps: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: /LEVEL 1.*Protected branch/ }));
    await userEvent.click(canvas.getByRole('button', { name: /^Node details/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'Detach…' }));
    const detach = within(canvas.getByRole('dialog', { name: 'Detach this world?' }));
    await userEvent.click(detach.getByRole('button', { name: 'Detach world' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents.map((document) => document.map.id)).toEqual(['one', 'two']);
    expect(memory.library().library.links).toEqual([]);
    await userEvent.selectOptions(canvas.getByLabelText('Or link an existing map'), 'two');
    await userEvent.click(canvas.getByRole('button', { name: 'Link world' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.links).toEqual([{ sourceMapId: 'one', sourceNodeId: 'branch', targetMapId: 'two' }]);
    await userEvent.click(canvas.getByRole('button', { name: '+ Child node' }));
    const name = within(canvas.getByRole('dialog', { name: 'Add a child node' }));
    await userEvent.type(name.getByLabelText('Node text'), '   ');
    await userEvent.click(name.getByRole('button', { name: 'Add child' }));
    expect(canvas.getByRole('dialog')).toBeVisible();
    expect(memory.library().library.documents[0]?.map.nodes).toHaveLength(3);
    await userEvent.clear(name.getByLabelText('Node text'));
    await userEvent.type(name.getByLabelText('Node text'), ' New child ');
    await userEvent.click(name.getByRole('button', { name: 'Add child' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(canvas.getByLabelText('Node text')).toHaveValue('New child');
    await userEvent.selectOptions(canvas.getByLabelText('Parent node'), '');
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(workspace.currentDocument()?.map.nodes.find((node) => node.text === 'New child')?.parentId).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Delete subtree…' }));
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Delete subtree' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents[0]?.map.nodes).toHaveLength(3);
    expect(memory.library().library.documents[1]?.map.title).toBe('Second world');
  },
};
