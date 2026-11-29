import { useState } from 'react';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { ConfirmDialog, NameDialog } from '../src/renderer/src/shared/ui';

let cleanup: (() => void) | undefined;

function mount(element: ReactNode) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => root.render(element));
  cleanup = () => { root.unmount(); host.remove(); };
}

afterEach(() => { cleanup?.(); cleanup = undefined; });

it('focuses Cancel after showModal, handles native Escape, and returns focus without confirming', async () => {
  const confirm = vi.fn();
  const close = vi.fn();
  function Fixture() {
    const [open, setOpen] = useState(false);
    return <><button onClick={() => setOpen(true)}>Open confirmation</button>{open &&
      <ConfirmDialog title="Delete fixture?" confirmLabel="Delete fixture" onConfirm={confirm}
        onClose={() => { close(); setOpen(false); }}>Only fake data is present.</ConfirmDialog>}</>;
  }
  mount(<Fixture />);
  await userEvent.click(page.getByRole('button', { name: 'Open confirmation' }));
  await expect.poll(() => document.activeElement?.textContent).toBe('Cancel');
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
  expect(close).toHaveBeenCalledOnce();
  expect(confirm).not.toHaveBeenCalled();
  await expect.element(page.getByRole('button', { name: 'Open confirmation' })).toHaveFocus();
});

it('focuses the name input, enforces browser validity, submits trimmed text, and retains explicit errors', async () => {
  const submit = vi.fn();
  const close = vi.fn();
  mount(<NameDialog title="Name fixture" label="Fixture name" submitLabel="Save fixture"
    error="Fixture save failed; form retained." onSubmit={submit} onClose={close} />);
  const input = page.getByRole('textbox', { name: 'Fixture name' });
  await expect.element(input).toHaveFocus();
  await userEvent.fill(input, '   ');
  await userEvent.click(page.getByRole('button', { name: 'Save fixture' }));
  expect(submit).not.toHaveBeenCalled();
  await expect.element(page.getByRole('dialog')).toBeVisible();
  await userEvent.fill(input, '  User fixture name  ');
  await userEvent.keyboard('{Enter}');
  expect(submit).toHaveBeenCalledExactlyOnceWith('User fixture name');
  await expect.element(input).toHaveValue('  User fixture name  ');
  await expect.element(page.getByRole('alert')).toHaveTextContent('Fixture save failed; form retained.');
  await userEvent.click(page.getByRole('button', { name: 'Close dialog' }));
  expect(close).toHaveBeenCalledOnce();
});
