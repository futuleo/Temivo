import { expect, it } from 'vitest';
import { isolateRenderer } from './fixtures';

it('denies renderer fetch without dispatching a request, and fails cleanup even if a caller catches the error', async () => {
  const cleanup = isolateRenderer();
  await expect(window.fetch('https://fixture.invalid/never-contact')).rejects.toThrow('Unexpected fixture operation: renderer fetch');
  expect(cleanup).toThrow('Forbidden renderer operations: fetch');
});

it('denies unexpected bridge methods instead of providing a success-shaped fake', async () => {
  const cleanup = isolateRenderer();
  await expect(window.temivo.maps.loadLibrary()).rejects.toThrow('Unexpected fixture operation: maps.loadLibrary');
  expect(cleanup).toThrow('Forbidden renderer operations: maps.loadLibrary');
});

it('denies XMLHttpRequest before it can open a connection and restores the surrounding fixture guard', () => {
  const original = window.fetch;
  const cleanup = isolateRenderer();
  expect(() => new XMLHttpRequest().open('GET', 'https://fixture.invalid/never-contact')).toThrow('renderer XMLHttpRequest');
  expect(cleanup).toThrow('Forbidden renderer operations: XMLHttpRequest');
  expect(window.fetch).toBe(original);
});
