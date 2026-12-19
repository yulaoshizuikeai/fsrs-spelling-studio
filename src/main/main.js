'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const storage = require('./storage-service');
const audio = require('./audio-service');

const TITLEBAR_HEIGHT = 42;
const THEME_PALETTES = {
  light: { color: '#F7F7F5', symbolColor: '#18181B' },
  dark: { color: '#141517', symbolColor: '#ECECE8' }
};

let mainWindow = null;

function rectsOverlap(a, b) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function createWindow() {
  storage.ensureDataDir();
  const wb = storage.loadWindowBounds();
  const initialTheme = storage.loadInitialTheme();
  const palette = THEME_PALETTES[initialTheme];
  const iconPath = path.join(storage.ROOT_DIR, 'assets', 'icon.png');
  const htmlPath = path.join(storage.ROOT_DIR, 'src', 'renderer', 'index.html');

  const winWidth = Math.max(780, wb.width || 1080);
  const winHeight = Math.max(580, wb.height || 800);

  const winOpts = {
    width: winWidth,
    height: winHeight,
    minWidth: 780,
    minHeight: 580,
    title: 'FSRS 拼写工坊',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: palette.color,
      symbolColor: palette.symbolColor,
      height: TITLEBAR_HEIGHT
    },
    autoHideMenuBar: true,
    show: false,
    backgroundColor: palette.color,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  };

  if (
    Number.isFinite(wb.x) &&
    Number.isFinite(wb.y) &&
    wb.x > -10000 &&
    wb.y > -10000
  ) {
    const winRect = { x: wb.x, y: wb.y, width: winWidth, height: winHeight };
    const displays = screen.getAllDisplays();
    if (displays.some((d) => d && d.workArea && rectsOverlap(winRect, d.workArea))) {
      winOpts.x = wb.x;
      winOpts.y = wb.y;
    }
  }

  if (fs.existsSync(iconPath)) {
    winOpts.icon = iconPath;
  }

  Menu.setApplicationMenu(null);
  mainWindow = new BrowserWindow(winOpts);

  if (wb.isMaximized) {
    mainWindow.maximize();
  }

  mainWindow.loadFile(htmlPath);

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  // Fallback so the window is never stuck hidden if ready-to-show is delayed on Windows
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
      mainWindow.focus();
    }
  }, 1200);

  mainWindow.on('close', () => {
    storage.saveWindowBounds(mainWindow);
  });

  mainWindow.on('closed', () => {
    audio.cancelPrefetch();
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        shell.openExternal(url);
      }
    } catch (e) {
      // Ignore invalid URLs
    }
    return { action: 'deny' };
  });
}

function registerIpcHandlers() {
  ipcMain.handle('desktop:load-progress', () => storage.loadProgress());
  ipcMain.handle('desktop:save-progress', (_event, data) => storage.saveProgress(data));
  ipcMain.handle('desktop:clear-progress', () => storage.clearProgress());
  ipcMain.handle('desktop:get-data-dir', () => {
    storage.ensureDataDir();
    return storage.DATA_DIR;
  });
  ipcMain.handle('desktop:open-data-folder', async () => {
    storage.ensureDataDir();
    const err = await shell.openPath(storage.DATA_DIR);
    return { ok: !err, error: err || undefined };
  });

  ipcMain.handle('desktop:export-json', async (_event, data) => {
    const today = new Date().toISOString().slice(0, 10);
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '导出 FSRS 学习记录',
      defaultPath: `fsrs-spelling-backup-${today}.json`,
      filters: [{ name: 'JSON 文件', extensions: ['json'] }]
    });
    if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
    try {
      fs.writeFileSync(res.filePath, JSON.stringify(data, null, 2), 'utf-8');
      return { ok: true, filePath: res.filePath };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  });

  ipcMain.handle('desktop:import-json', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '导入 FSRS 学习记录',
      properties: ['openFile'],
      filters: [{ name: 'JSON 文件', extensions: ['json'] }]
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) {
      return { ok: false, cancelled: true };
    }
    const parsed = storage.readJsonSafe(res.filePaths[0]);
    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, error: '无法解析 JSON 文件' };
    }
    return { ok: true, data: parsed, filePath: res.filePaths[0] };
  });

  ipcMain.handle('desktop:export-file', async (_event, opts) => {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const defaultName = typeof safeOpts.defaultName === 'string' && safeOpts.defaultName
      ? safeOpts.defaultName
      : 'export.txt';
    const content = typeof safeOpts.content === 'string'
      ? safeOpts.content
      : (safeOpts.content == null ? '' : String(safeOpts.content));
    const filters = Array.isArray(safeOpts.filters) && safeOpts.filters.length > 0
      ? safeOpts.filters
      : [{ name: '所有文件', extensions: ['*'] }];
    const res = await dialog.showSaveDialog(mainWindow, {
      title: typeof safeOpts.title === 'string' && safeOpts.title ? safeOpts.title : '导出文件',
      defaultPath: defaultName,
      filters
    });
    if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
    try {
      fs.writeFileSync(res.filePath, content, 'utf-8');
      return { ok: true, filePath: res.filePath };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  });

  ipcMain.handle('desktop:import-text-file', async (_event, opts) => {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const title = typeof safeOpts.title === 'string' && safeOpts.title ? safeOpts.title : '导入文件';
    const filters = Array.isArray(safeOpts.filters) && safeOpts.filters.length > 0
      ? safeOpts.filters
      : [
          { name: '词表文件 (CSV / TSV / TXT / JSON)', extensions: ['csv', 'tsv', 'txt', 'json'] },
          { name: '所有文件', extensions: ['*'] }
        ];
    const res = await dialog.showOpenDialog(mainWindow, {
      title,
      properties: ['openFile'],
      filters
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) {
      return { ok: false, cancelled: true };
    }
    const filePath = res.filePaths[0];
    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      return { ok: true, content, filePath };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  });

  ipcMain.handle('desktop:set-theme-overlay', (_event, opts) => {
    if (!mainWindow || mainWindow.isDestroyed() || !opts || typeof opts !== 'object') {
      return { ok: false };
    }
    const color = typeof opts.color === 'string' ? opts.color : THEME_PALETTES.light.color;
    const symbolColor = typeof opts.symbolColor === 'string' ? opts.symbolColor : THEME_PALETTES.light.symbolColor;
    const height = Number.isFinite(opts.height) ? opts.height : TITLEBAR_HEIGHT;
    try {
      mainWindow.setBackgroundColor(color);
      if (typeof mainWindow.setTitleBarOverlay === 'function') {
        mainWindow.setTitleBarOverlay({ color, symbolColor, height });
      }
      return { ok: true };
    } catch (e) {
      return { ok: false };
    }
  });

  // Online human pronunciation API + disk MP3 cache
  ipcMain.handle('desktop:get-audio', (_event, payload) => {
    if (!payload || !payload.word) return { ok: false, error: 'Missing word' };
    return audio.getAudio(payload.word, payload.accent);
  });
  ipcMain.handle('desktop:get-audio-cache-stats', () => audio.getCacheStats());
  ipcMain.handle('desktop:clear-audio-cache', () => audio.clearCache());
  ipcMain.handle('desktop:prefetch-audio-batch', async (event, opts) => {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    return audio.prefetchBatch(safeOpts, (progress) => {
      try {
        if (event && event.sender && !event.sender.isDestroyed()) {
          event.sender.send('desktop:audio-prefetch-progress', progress);
        }
      } catch (e) {
        // Ignore send errors if window is closing
      }
    });
  });
  ipcMain.handle('desktop:cancel-audio-prefetch', () => audio.cancelPrefetch());
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.setAlwaysOnTop(true);
      mainWindow.focus();
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.setAlwaysOnTop(false);
        }
      }, 200);
    }
  });

  app.whenReady().then(() => {
    registerIpcHandlers();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
