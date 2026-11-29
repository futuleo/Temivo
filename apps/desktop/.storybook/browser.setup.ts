import { afterEach, beforeAll, beforeEach, expect } from 'vitest';
import { commands } from 'vitest/browser';
import { isolateRenderer } from '../stories/fixtures';
import '../src/renderer/src/styles.css';

beforeAll(async () => { await commands.guardNetwork(); });
beforeEach(() => {
  const cleanup = isolateRenderer();
  return cleanup;
});
afterEach(async () => { expect(await commands.networkViolations()).toEqual([]); });
