import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { WorkspaceView } from '../src/renderer/src/app/WorkspaceView';
import { settingsFixture, workspaceFixture } from './fixtures';

type Fixture = Awaited<ReturnType<typeof workspaceFixture>>;
const meta = {
  title: 'Workspace/Library dialogs',
  loaders: [async () => {
    const fixture = await workspaceFixture();
    fixture.workspace.showLibrary();
    return { fixture };
  }],
  render: (_args, { loaded }) => <WorkspaceView workspace={(loaded['fixture'] as Fixture).workspace}
    settings={settingsFixture()} aiReady={false} />,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const CollectionsAreFlatMembershipsNotOwnership: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Create collection' }));
    const create = within(canvas.getByRole('dialog', { name: 'Create a collection' }));
    await userEvent.type(create.getByLabelText('Collection name'), 'Learning');
    await userEvent.click(create.getByRole('button', { name: 'Create collection' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    const first = canvas.getByRole('heading', { name: 'First world', level: 2 }).closest('article')!;
    await userEvent.click(within(first).getByRole('button', { name: 'Collections…' }));
    const organize = within(canvas.getByRole('dialog', { name: 'Organize in collections' }));
    await userEvent.click(organize.getByRole('checkbox', { name: 'Learning' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    await userEvent.click(organize.getByRole('checkbox', { name: 'Learning' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.collections[0]?.mapIds).toEqual([]);
    await userEvent.click(organize.getByRole('checkbox', { name: 'Learning' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    await userEvent.click(organize.getByRole('button', { name: 'Done' }));
    await userEvent.click(within(canvas.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: /Learning/ }));
    expect(canvas.queryByRole('heading', { name: 'Second world', level: 2 })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: 'Rename collection…' }));
    const rename = within(canvas.getByRole('dialog', { name: 'Rename collection' }));
    await userEvent.clear(rename.getByLabelText('Collection name'));
    await userEvent.type(rename.getByLabelText('Collection name'), 'Renamed learning');
    await userEvent.click(rename.getByRole('button', { name: 'Rename collection' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    await userEvent.click(canvas.getByRole('button', { name: 'Delete collection…' }));
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Delete collection' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.collections).toEqual([]);
    expect(memory.library().library.documents.map((document) => document.map.id)).toEqual(['one', 'two']);
    expect(memory.library().library.links).toHaveLength(1);
    await userEvent.type(canvas.getByLabelText('Search maps by title'), 'no such map');
    expect(canvas.getByRole('heading', { name: 'No matching worlds' })).toBeVisible();
    await userEvent.clear(canvas.getByLabelText('Search maps by title'));
    expect(canvas.getByRole('heading', { name: 'First world', level: 2 })).toBeVisible();
  },
};

export const LibraryOverviewFollowsActualVisitedPath: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Expand linked worlds of First world' }));
    const overview = within(canvas.getByRole('list', { name: 'Linked worlds overview' }));
    await userEvent.click(overview.getByRole('button', { name: 'Second world' }));
    await canvas.findByRole('heading', { name: 'Second world', level: 1 });
    expect(workspace.getSnapshot().path?.steps).toEqual([
      { mapId: 'one', viaNodeId: null }, { mapId: 'two', viaNodeId: 'branch' },
    ]);
    await userEvent.click(within(canvas.getByRole('navigation', { name: 'Visited worlds' })).getByRole('button', { name: 'First world' }));
    await canvas.findByRole('heading', { name: 'First world', level: 1 });
    expect(workspace.getSnapshot().path?.steps).toEqual([{ mapId: 'one', viaNodeId: null }]);
    await userEvent.click(canvas.getByRole('button', { name: 'Navigation' }));
    await userEvent.click(within(canvas.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: /All maps/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'Collapse linked worlds of First world' }));
    expect(overview.queryByRole('button', { name: 'Second world' })).not.toBeInTheDocument();
    expect(memory.saveLibrary).not.toHaveBeenCalled();
  },
};

export const CreateAndDeleteMapNeverDeleteItsLinkedWorld: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { workspace, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: '+ New map' }));
    const create = within(canvas.getByRole('dialog', { name: 'Create a map' }));
    await userEvent.type(create.getByLabelText('Central word or phrase'), 'Local new world');
    expect(create.queryByRole('checkbox')).not.toBeInTheDocument();
    await userEvent.click(create.getByRole('button', { name: 'Create map' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    await canvas.findByRole('heading', { name: 'Local new world', level: 1 });
    expect(memory.library().library.documents).toHaveLength(3);
    expect(memory.generate).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole('button', { name: '+ Root node' }));
    const root = within(canvas.getByRole('dialog', { name: 'Add a root node' }));
    await userEvent.type(root.getByLabelText('Node text'), 'Second root');
    await userEvent.click(root.getByRole('button', { name: 'Add node' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(workspace.currentDocument()?.map.nodes.filter((node) => node.parentId === null)).toHaveLength(2);
    await userEvent.click(canvas.getByRole('button', { name: 'All maps' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Delete First world' }));
    const remove = within(canvas.getByRole('dialog', { name: 'Delete this map?' }));
    await userEvent.click(remove.getByRole('button', { name: 'Cancel' }));
    expect(memory.library().library.documents.some((document) => document.map.id === 'one')).toBe(true);
    await userEvent.click(canvas.getByRole('button', { name: 'Delete First world' }));
    await userEvent.click(within(canvas.getByRole('dialog')).getByRole('button', { name: 'Delete map' }));
    await waitFor(() => expect(workspace.getSnapshot().saving).toBe(false));
    expect(memory.library().library.documents.map((document) => document.map.id)).toEqual(['two', 'fixture-1']);
    expect(memory.library().library.links).toEqual([]);
    expect(memory.library().library.retiredMapIds).toContain('one');
  },
};
