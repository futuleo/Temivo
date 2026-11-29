export interface HistoryShortcutActions {
  undo(): boolean;
  redo(): boolean;
}

export function handleHistoryShortcut(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'repeat' | 'defaultPrevented' | 'preventDefault'>,
  editable: boolean, actions: HistoryShortcutActions,
): void {
  if (editable || event.defaultPrevented || event.repeat || event.altKey ||
    !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
  if (event.shiftKey ? actions.redo() : actions.undo()) event.preventDefault();
}
