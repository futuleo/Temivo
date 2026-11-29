import type { Preview } from '@storybook/react-vite';
import { isolateRenderer } from '../stories/fixtures';
import '../src/renderer/src/styles.css';

const preview: Preview = {
  parameters: { layout: 'fullscreen' },
  beforeEach: () => isolateRenderer(),
};

export default preview;
