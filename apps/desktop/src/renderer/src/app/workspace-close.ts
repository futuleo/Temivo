import type { Workspace } from './workspace';

interface CloseEvent {
  preventDefault(): void;
  returnValue: unknown;
}

interface CloseTarget {
  addEventListener(type: 'beforeunload', listener: (event: CloseEvent) => void): void;
  removeEventListener(type: 'beforeunload', listener: (event: CloseEvent) => void): void;
}

export function protectWorkspaceClose(
  target: CloseTarget,
  workspace: Workspace,
  otherUnsaved: () => boolean,
): () => void {
  const listener = (event: CloseEvent) => {
    const state = workspace.getSnapshot();
    if (workspace.hasUnbackedDrafts()) void workspace.flushDraftRecovery();
    if (state.dirty || state.saving || workspace.hasUnbackedDrafts() ||
      state.generation !== null || state.proposals.size > 0 || otherUnsaved()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  target.addEventListener('beforeunload', listener);
  return () => target.removeEventListener('beforeunload', listener);
}
