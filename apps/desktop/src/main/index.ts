import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { app, BrowserWindow, dialog, safeStorage, session, shell } from 'electron';

import { registerAiIpc } from './ai-ipc';
import { createAiKeyCodec } from './ai-key-protection';
import { AiProviderTransport } from './ai-provider-transport';
import { AiSettingsStore } from './ai-settings-store';
import { registerMindMapIpc } from './mind-map-ipc';
import { SqliteMindMapRepository } from './mind-map-repository';
import { DraftRecoveryStore } from './draft-recovery-store';
import { registerDraftRecoveryIpc } from './draft-recovery-ipc';
import { registerLibraryFilesIpc } from './library-files-ipc';
import { readBackupFile, writeExportFile } from './library-file-io';

const rendererDevUrl = process.env['ELECTRON_RENDERER_URL'];
const ownedWindows = new Set<BrowserWindow>();
let ai: ReturnType<typeof registerAiIpc> | undefined;

function createMainWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 640,
    minHeight: 480,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  const contents = mainWindow.webContents;
  ownedWindows.add(mainWindow);
  mainWindow.once('closed', () => {
    ownedWindows.delete(mainWindow);
    ai?.cancelOwner(contents);
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  contents.on('will-prevent-unload', (event) => {
    // The renderer flushes pending checkpoints but continues guarding until acknowledged.
    if (!ownedWindows.has(mainWindow) || mainWindow.isDestroyed() || contents.isDestroyed()) return;
    const frame = contents.mainFrame;
    try {
      const response = dialog.showMessageBoxSync(mainWindow, {
        type: 'warning',
        title: 'Work is not saved yet',
        message: 'Keep this window open to finish saving.',
        detail: 'Draft recovery may still be pending or failed. Applied changes, AI proposals and provider forms have separate save guards. Closing now can lose unacknowledged work.',
        buttons: ['Keep open', 'Close without saving'],
        defaultId: 0,
        cancelId: 0,
      });
      if (response === 1 && ownedWindows.has(mainWindow) && !mainWindow.isDestroyed() &&
        !contents.isDestroyed() && contents.mainFrame === frame) event.preventDefault();
    } catch {
      console.error('Close confirmation failed. The window remains protected.');
    }
  });

  // Never open new Electron windows from content; hand http(s) links to the system browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // The renderer is a single-page app: block any attempt to navigate it away.
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  if (rendererDevUrl && !app.isPackaged) {
    void mainWindow.loadURL(rendererDevUrl);
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

void app.whenReady().then(() => {
  const dataDirectory = app.getPath('userData');
  mkdirSync(dataDirectory, { recursive: true });
  const repository = new SqliteMindMapRepository(join(dataDirectory, 'temivo.sqlite'));
  const isTrustedSender: Parameters<typeof registerMindMapIpc>[1] = (event) =>
    !event.sender.isDestroyed() &&
    event.senderFrame !== null && event.senderFrame === event.sender.mainFrame &&
    [...ownedWindows].some((window) => !window.isDestroyed() && window.webContents === event.sender);
  registerMindMapIpc(repository, isTrustedSender);
  registerLibraryFilesIpc({
    open: (event) => dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender)!, {
      title: 'Import library copies', properties: ['openFile'], filters: [{ name: 'Temivo library backup', extensions: ['json'] }],
    }),
    save: (event, extension) => dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender)!, {
      title: 'Save exported file', defaultPath: `temivo-export.${extension}`,
      filters: [{ name: 'Temivo export', extensions: [extension] }],
    }),
    read: readBackupFile, write: writeExportFile,
  }, isTrustedSender);
  const drafts = new DraftRecoveryStore(join(dataDirectory, 'node-drafts.sqlite'));
  registerDraftRecoveryIpc(drafts, isTrustedSender);
  ai = registerAiIpc({
    repository,
    settings: new AiSettingsStore(join(dataDirectory, 'ai-settings.json'), createAiKeyCodec(safeStorage, process.platform)),
    transport: new AiProviderTransport({ fetch: globalThis.fetch }),
    createId: randomUUID,
  }, isTrustedSender);
  app.on('before-quit', () => {
    for (const window of ownedWindows) ai?.cancelOwner(window.webContents);
  });
  app.once('will-quit', () => ai?.dispose());
  app.once('quit', () => {
    ai?.dispose();
    repository.close();
    drafts.close();
  });

  // The app does not need camera, microphone, notifications, etc. yet.
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });

  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
}).catch((error: unknown) => {
  console.error('Unable to initialize Temivo.', error);
  dialog.showErrorBox('Unable to start Temivo', 'Local storage could not be initialized. Your maps were not reset.');
  app.exit(1);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
