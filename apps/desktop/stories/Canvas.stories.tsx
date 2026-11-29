import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { createMapDocument } from '@temivo/core';
import { NodeCanvas } from '../src/renderer/src/entities/map';
import type { NodeCanvasProps } from '../src/renderer/src/entities/map';
import { libraryFixture } from './fixtures';

function InteractiveCanvas(args: NodeCanvasProps) {
  const [selected, setSelected] = useState(args.selectedNodeId);
  const [expanded, setExpanded] = useState(args.expandedNodeIds);
  return <div style={{ width: 900, height: 650 }}><NodeCanvas {...args} selectedNodeId={selected} expandedNodeIds={expanded}
    onSelect={(id) => { args.onSelect(id); setSelected(id); }}
    onToggle={(id) => { args.onToggle(id); setExpanded(expanded.includes(id) ? expanded.filter((entry) => entry !== id) : [...expanded, id]); }} /></div>;
}

const library = libraryFixture();
const meta = {
  title: 'Map/Canvas',
  component: NodeCanvas,
  render: (args) => <InteractiveCanvas {...args} />,
  args: {
    document: library.documents[0]!, links: library.links, selectedNodeId: 'root',
    expandedNodeIds: ['root', 'branch'], onSelect: fn(), onToggle: fn(), onOpenWorld: fn(),
  },
} satisfies Meta<typeof NodeCanvas>;
export default meta;
type Story = StoryObj<typeof meta>;

export const CardCallbacksAndCollapse: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const branch = canvas.getByRole('button', { name: /LEVEL 1.*Protected branch/ });
    await userEvent.click(branch);
    expect(branch).toHaveAttribute('aria-pressed', 'true');
    expect(args.onSelect).toHaveBeenCalledTimes(1);
    expect(args.onSelect).toHaveBeenCalledWith('branch');
    await userEvent.click(canvas.getByRole('button', { name: 'Collapse 1 branches of Protected branch' }));
    expect(args.onToggle).toHaveBeenCalledTimes(1);
    expect(args.onToggle).toHaveBeenCalledWith('branch');
    expect(canvas.queryByRole('button', { name: /Saved leaf/ })).not.toBeInTheDocument();
    expect(args.document.map.nodes).toHaveLength(3);
    await userEvent.click(canvas.getByRole('button', { name: 'Open world linked from Protected branch' }));
    expect(args.onOpenWorld).toHaveBeenCalledTimes(1);
    expect(args.onOpenWorld).toHaveBeenCalledWith('branch');
    expect(args.onSelect).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole('button', { name: 'Expand 1 branches of Protected branch' }));
    expect(canvas.getByRole('button', { name: /Saved leaf/ })).toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: 'Zoom in' }));
    expect(canvas.getByLabelText('Canvas zoom')).not.toHaveTextContent('0%');
    await userEvent.click(canvas.getByRole('button', { name: 'Fit map' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Focus selected' }));
  },
};

export const EmptyWorld: Story = {
  args: { document: createMapDocument({ id: 'empty', title: '', nodes: [] }), links: [], selectedNodeId: null, expandedNodeIds: [] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    expect(canvas.getByText('A little space for a big idea.')).toBeVisible();
    expect(canvas.getByRole('button', { name: 'Focus selected' })).toBeDisabled();
  },
};
