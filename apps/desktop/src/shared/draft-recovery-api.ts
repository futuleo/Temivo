import type { DesktopResult } from './desktop-api';

export interface RecoveryFields {
  readonly text: string;
  readonly description: string;
  readonly instructions: string;
  readonly detail: 'brief' | 'detailed';
  readonly depth: string;
}

export interface RecoveryEntry {
  readonly mapId: string;
  readonly nodeId: string;
  readonly draft: {
    readonly fields: RecoveryFields;
    readonly original: RecoveryFields;
    readonly base: string;
  };
}

export interface RecoverySnapshot {
  readonly revision: number;
  readonly entries: readonly RecoveryEntry[];
}

export interface DraftRecoveryApi {
  load(): Promise<DesktopResult<RecoverySnapshot>>;
  save(entries: readonly RecoveryEntry[], expectedRevision: number): Promise<DesktopResult<RecoverySnapshot>>;
}

export const DRAFT_RECOVERY_CHANNELS = {
  load: 'node-drafts:load',
  save: 'node-drafts:save',
} as const;
