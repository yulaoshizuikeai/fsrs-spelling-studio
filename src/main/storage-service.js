'use strict';

const fs = require('fs');
const path = require('path');

let electronApp = null;
try {
  ({ app: electronApp } = require('electron'));
} catch (e) {
  // Allow requiring storage-service outside Electron main process
}

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const DATA_DIR = (electronApp && electronApp.isPackaged)
  ? path.join(electronApp.getPath('userData'), 'user_data')
  : path.join(ROOT_DIR, 'user_data');
const PROGRESS_FILE = path.join(DATA_DIR, 'progress.json');
const BACKUP_FILE = path.join(DATA_DIR, 'progress.bak.json');
const WINDOW_FILE = path.join(DATA_DIR, 'window.json');

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

let tmpSeq = 0;

function writeJsonAtomic(filePath, data) {
  ensureDataDir();
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
  const text = JSON.stringify(data, null, 2);
  try {
    fs.writeFileSync(tmpPath, text, 'utf-8');
    if (fs.existsSync(filePath) && filePath === PROGRESS_FILE) {
      try {
        fs.copyFileSync(filePath, BACKUP_FILE);
      } catch (e) {
        // Ignore rolling backup copy error
      }
    }
    fs.renameSync(tmpPath, filePath);
  } catch (e) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (cleanupErr) {
      // Ignore temp cleanup error
    }
    throw e;
  }
}

function isValidProgress(obj) {
  return Boolean(
    obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    obj.cards &&
    typeof obj.cards === 'object' &&
    !Array.isArray(obj.cards)
  );
}

function loadProgress() {
  ensureDataDir();
  const primary = readJsonSafe(PROGRESS_FILE);
  if (isValidProgress(primary)) return { data: primary, source: 'progress.json' };
  const backup = readJsonSafe(BACKUP_FILE);
  if (isValidProgress(backup)) return { data: backup, source: 'progress.bak.json' };
  return { data: null, source: null };
}

function saveProgress(data) {
  try {
    writeJsonAtomic(PROGRESS_FILE, data);
    return { ok: true, file: PROGRESS_FILE };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

function clearProgress() {
  try {
    if (fs.existsSync(PROGRESS_FILE)) fs.unlinkSync(PROGRESS_FILE);
    if (fs.existsSync(BACKUP_FILE)) fs.unlinkSync(BACKUP_FILE);
    return { ok: true };
  } catch (e) {
    return { ok: false };
  }
}

function loadInitialTheme() {
  const { data } = loadProgress();
  if (data && data.settings && data.settings.theme === 'dark') {
    return 'dark';
  }
  return 'light';
}

function loadWindowBounds() {
  const saved = readJsonSafe(WINDOW_FILE);
  if (saved && Number.isFinite(saved.width) && Number.isFinite(saved.height)) {
    return saved;
  }
  return { width: 1080, height: 800, isMaximized: false };
}

function saveWindowBounds(win) {
  if (!win || win.isDestroyed()) return;
  const isMaximized = win.isMaximized();
  const isMinimized = win.isMinimized();
  const bounds = (isMaximized || isMinimized) ? win.getNormalBounds() : win.getBounds();
  if (
    !bounds ||
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height) ||
    bounds.width < 200 ||
    bounds.height < 200 ||
    bounds.x <= -10000 ||
    bounds.y <= -10000
  ) {
    return;
  }
  writeJsonAtomic(WINDOW_FILE, {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    isMaximized
  });
}

module.exports = {
  ROOT_DIR,
  DATA_DIR,
  PROGRESS_FILE,
  BACKUP_FILE,
  WINDOW_FILE,
  ensureDataDir,
  readJsonSafe,
  writeJsonAtomic,
  isValidProgress,
  loadProgress,
  saveProgress,
  clearProgress,
  loadInitialTheme,
  loadWindowBounds,
  saveWindowBounds
};
