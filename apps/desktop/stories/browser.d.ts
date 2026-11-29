import type { browserCommands } from '../.storybook/browser-commands';

declare module 'vitest/browser' {
  interface BrowserCommands {
    validateExportPng: (data: string, width: number, height: number) => Promise<number>;
    guardNetwork: () => Promise<void>;
    networkViolations: () => Promise<string[]>;
    dragBoard: (delta: { x: number; y: number }, cancel: boolean, hold?: boolean) => Promise<void>;
    wheelBoard: (delta: { x: number; y: number }, zoom: boolean) => Promise<void>;
    dragNode: (delta: { x: number; y: number }, mode: 'finish' | 'escape' | 'cancel' | 'lost' | 'hold') => Promise<void>;
    releasePointer: () => Promise<void>;
    selectCardText: () => Promise<void>;
  }
}

// Type-check server commands without bundling their Node/Playwright implementation in stories.
export type FixtureBrowserCommands = typeof browserCommands;
