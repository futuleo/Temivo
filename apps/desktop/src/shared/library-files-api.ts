import type { MapLibrary } from '@temivo/core';
import type { DesktopResult } from './desktop-api';

export const LIBRARY_FILE_CHANNELS = {
  open: 'library-files:open-backup',
  save: 'library-files:save-export',
} as const;

export type FileOutcome<T> = { readonly status: 'cancelled' } | { readonly status: 'completed'; readonly value: T };
export type ExportRequest =
  | { readonly kind: 'backup'; readonly content: string }
  | { readonly kind: 'map'; readonly library: MapLibrary; readonly mapId: string; readonly format: 'svg' | 'markdown' }
  | { readonly kind: 'png'; readonly data: string; readonly width: number; readonly height: number };

export interface LibraryFilesApi {
  openBackup(): Promise<DesktopResult<FileOutcome<string>>>;
  saveExport(request: ExportRequest): Promise<DesktopResult<FileOutcome<null>>>;
}
