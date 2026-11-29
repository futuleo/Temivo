import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { App } from '../src/renderer/src/app';
import type { AiSettingsSummary, AiSettingsUpdate, DesktopResult } from '../src/shared/desktop-api';
import { deferred, memoryApi } from './fixtures';

function appFixture() {
  const memory = memoryApi();
  let summary: AiSettingsSummary = { config: null, hasKey: false };
  const getSettings = fn(async (): Promise<DesktopResult<AiSettingsSummary>> => ({ ok: true, value: summary }));
  const updateSettings = fn(async (update: AiSettingsUpdate): Promise<DesktopResult<AiSettingsSummary>> => {
    summary = { config: update.config, hasKey: update.keyAction.kind === 'replace' || (update.keyAction.kind === 'keep' && summary.hasKey) };
    return { ok: true, value: summary };
  });
  return { memory, getSettings, updateSettings, api: { ...memory.api, ai: { ...memory.api.ai, getSettings, updateSettings } } };
}

type Fixture = ReturnType<typeof appFixture>;
const meta = {
  title: 'Workspace/Provider settings with fake bridge',
  loaders: [() => ({ fixture: appFixture() })],
  render: (_args, { loaded }) => <App api={(loaded['fixture'] as Fixture).api} />,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const WriteOnlyFormAndSavedMetadata: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { updateSettings, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Settings' }));
    await userEvent.selectOptions(canvas.getByLabelText('Provider protocol'), 'anthropic');
    await userEvent.type(canvas.getByLabelText('API base URL'), 'https://fixture.invalid/v1');
    await userEvent.type(canvas.getByLabelText('Model ID'), 'fixture-model');
    await userEvent.selectOptions(canvas.getByLabelText('Credential action'), 'replace');
    const key = canvas.getByLabelText('New API key');
    expect(key).toHaveAttribute('type', 'password');
    await userEvent.type(key, 'synthetic-fixture-not-secret');
    await userEvent.selectOptions(canvas.getByLabelText('Credential action'), 'remove');
    expect(canvas.queryByLabelText('New API key')).not.toBeInTheDocument();
    await userEvent.selectOptions(canvas.getByLabelText('Credential action'), 'replace');
    expect(canvas.getByLabelText('New API key')).toHaveValue('');
    await userEvent.type(canvas.getByLabelText('New API key'), 'synthetic-fixture-not-secret');
    await userEvent.click(canvas.getByRole('button', { name: 'Save settings' }));
    await canvas.findByText('Key configured');
    expect(updateSettings).toHaveBeenCalledWith({
      config: { provider: 'anthropic', endpoint: 'https://fixture.invalid/v1', model: 'fixture-model' },
      keyAction: { kind: 'replace', key: 'synthetic-fixture-not-secret' },
    });
    expect(canvas.queryByLabelText('New API key')).not.toBeInTheDocument();
    expect(canvas.getByRole('button', { name: 'Save settings' })).toBeDisabled();
    expect(memory.generate).not.toHaveBeenCalled();
    expect(memory.saveLibrary).not.toHaveBeenCalled();
  },
};

export const RetryLoadingDoesNotReplaceFormDraft: Story = {
  loaders: [() => {
    const fixture = appFixture();
    fixture.getSettings.mockResolvedValueOnce({ ok: false, error: { code: 'SETTINGS_READ', message: 'Fixture settings could not be read.' } });
    return { fixture };
  }],
  play: async ({ canvasElement, loaded }) => {
    const { getSettings, updateSettings, memory } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Settings' }));
    await canvas.findByText('Fixture settings could not be read.');
    await userEvent.type(canvas.getByLabelText('API base URL'), 'https://draft.invalid/v2');
    await userEvent.type(canvas.getByLabelText('Model ID'), 'typed-before-retry');
    expect(canvas.getByRole('button', { name: 'Save settings' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry loading settings' }));
    await waitFor(() => expect(getSettings).toHaveBeenCalledTimes(2));
    expect(canvas.getByLabelText('API base URL')).toHaveValue('https://draft.invalid/v2');
    expect(canvas.getByLabelText('Model ID')).toHaveValue('typed-before-retry');
    expect(canvas.getByRole('button', { name: 'Save settings' })).toBeEnabled();
    updateSettings.mockResolvedValueOnce({ ok: false, error: { code: 'SETTINGS_WRITE', message: 'Fixture settings write failed.' } });
    await userEvent.click(canvas.getByRole('button', { name: 'Save settings' }));
    await canvas.findByText('Fixture settings write failed.');
    expect(canvas.getByLabelText('Model ID')).toHaveValue('typed-before-retry');
    await userEvent.click(canvas.getByRole('button', { name: 'Save settings' }));
    await canvas.findByText(/Settings saved. No provider request was sent/);
    expect(memory.generate).not.toHaveBeenCalled();
  },
};

export const LateSaveKeepsNewerSettingsTyping: Story = {
  play: async ({ canvasElement, loaded }) => {
    const { updateSettings } = loaded['fixture'] as Fixture;
    const canvas = within(canvasElement);
    const gate = deferred<void>();
    const save = updateSettings.getMockImplementation()!;
    updateSettings.mockImplementationOnce(async (update) => { await gate.promise; return save(update); });
    try {
      await userEvent.click(await canvas.findByRole('button', { name: 'Settings' }));
      await userEvent.type(canvas.getByLabelText('API base URL'), 'https://fixture.invalid/v1');
      await userEvent.type(canvas.getByLabelText('Model ID'), 'submitted-model');
      await userEvent.click(canvas.getByRole('button', { name: 'Save settings' }));
      await userEvent.clear(canvas.getByLabelText('Model ID'));
      await userEvent.type(canvas.getByLabelText('Model ID'), 'newer-model');
      expect(canvas.getByRole('button', { name: 'Saving settings…' })).toBeDisabled();
      gate.resolve();
      await canvas.findByText(/Settings saved. No provider request was sent/);
      expect(canvas.getByLabelText('Model ID')).toHaveValue('newer-model');
      expect(canvas.getByRole('button', { name: 'Save settings' })).toBeEnabled();
    } finally { gate.resolve(); }
  },
};
