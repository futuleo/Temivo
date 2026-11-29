import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { applyGenerationPlan, beginGeneration, planGeneration, reparentNode } from '@temivo/core';
import { GenerationReview } from '../src/renderer/src/features/generation-review';
import type { GenerationReviewProps } from '../src/renderer/src/features/generation-review';
import { libraryFixture } from './fixtures';

const library = reparentNode(reparentNode(libraryFixture(), 'one', 'leaf', 'root'), 'one', 'branch', 'leaf');
const begun = beginGeneration(library, 'one', 'root');
const result = applyGenerationPlan(begun.library, planGeneration(begun.library, begun.request, [
  { kind: 'upsert', nodeId: 'branch', parentId: 'root', text: 'Proposed parent', description: 'Parent proposal' },
  { kind: 'upsert', nodeId: 'new-child', parentId: 'branch', text: 'Proposed dependent child', description: 'Child proposal' },
  { kind: 'remove', nodeId: 'leaf' },
]));

function SelectableReview(args: GenerationReviewProps) {
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  return <GenerationReview {...args} selectedIds={selectedIds} onToggle={(id) => {
    args.onToggle(id);
    setSelectedIds(selectedIds.includes(id) ? selectedIds.filter((entry) => entry !== id) : [...selectedIds, id]);
  }} />;
}

const meta = {
  title: 'AI/Proposal comparisons',
  component: GenerationReview,
  render: (args) => <SelectableReview {...args} />,
  args: {
    document: result.library.documents[0]!, pending: result.pendingConflicts!, selectedIds: [],
    disabled: false, stale: false, onToggle: fn(), onAccept: fn(), onReject: fn(),
  },
} satisfies Meta<typeof GenerationReview>;
export default meta;
type Story = StoryObj<typeof meta>;

export const DependentNewNodeAndRemovalAreNotAppliedBySelection: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    expect(canvas.getByText('Not yet created')).toBeVisible();
    expect(canvas.getByText('Depends on another proposed change')).toBeVisible();
    expect(canvas.getByText('Parent: Proposed parent')).toBeVisible();
    expect(canvas.getByText(/Surviving children are kept; linked worlds stay independent/)).toBeVisible();
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Proposed dependent child' }));
    expect(args.onToggle).toHaveBeenCalledWith('new-child');
    expect(args.document.map.nodes.some((node) => node.id === 'new-child')).toBe(false);
    await userEvent.click(canvas.getByRole('button', { name: 'Apply 1 selected…' }));
    expect(args.onAccept).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole('button', { name: 'Keep my content / dismiss' }));
    expect(args.onReject).toHaveBeenCalledTimes(1);
  },
};

export const StaleComparisonDisablesEverySelection: Story = {
  args: { stale: true },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    for (const checkbox of canvas.getAllByRole('checkbox')) expect(checkbox).toBeDisabled();
    expect(canvas.getByRole('button', { name: 'Apply 0 selected…' })).toBeDisabled();
    expect(args.onAccept).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole('button', { name: 'Keep my content / dismiss' }));
    expect(args.onReject).toHaveBeenCalledTimes(1);
  },
};
