/**
 * Storage Engine: Resilient Dual-Layer Persistence
 * 1. Primary fast sync: localStorage
 * 2. Secondary durable mirror: IndexedDB (auto-recovers if localStorage is cleared)
 * 3. Optional local file sync: File System Access API (Edge / Chrome)
 */
(function (global) {
  'use strict';

  const STORE_KEY = 'FSRS_SPELLING_STUDIO_V1';
  const IDB_NAME = 'fsrs_spelling_studio_db';
  const IDB_STORE = 'snapshots';
  const IDB_KEY = 'latest';

  let idbPromise = null;
  let boundFileHandle = null;
  let fileSyncTimer = null;
  let debounceTimer = null;
  let pendingData = null;
  let pendingCallback = null;

  function openIDB() {
    if (idbPromise) return idbPromise;
    if (!global.indexedDB) return Promise.resolve(null);

    idbPromise = new Promise((resolve) => {
      try {
        const req = global.indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
    return idbPromise;
  }

  function loadSync() {
    try {
      const raw = global.localStorage.getItem(STORE_KEY);
      if (raw) {
        return JSON.parse(raw);
      }
    } catch (e) {
      // Ignore corrupt localStorage
    }
    return null;
  }

  function saveIDB(data) {
    return openIDB().then((db) => {
      if (!db) return false;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(data, IDB_KEY);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch (e) {
          resolve(false);
        }
      });
    });
  }

  function loadIDB() {
    return openIDB().then((db) => {
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch (e) {
          resolve(null);
        }
      });
    });
  }

  function isDesktop() {
    return !!(global.DesktopAPI && global.DesktopAPI.isDesktop);
  }

  function loadDesktop() {
    if (!isDesktop()) return Promise.resolve(null);
    return global.DesktopAPI.loadProgress().catch(() => null);
  }

  function clearAll() {
    clearTimeout(fileSyncTimer);
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    pendingData = null;
    pendingCallback = null;
    try {
      global.localStorage.removeItem(STORE_KEY);
    } catch (e) {}
    const desktopClear = isDesktop()
      ? Promise.resolve().then(() => global.DesktopAPI.clearProgress()).catch(() => {})
      : Promise.resolve();
    const idbClear = openIDB().then((db) => {
      if (!db) return;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).delete(IDB_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch (e) {
          resolve();
        }
      });
    });
    return Promise.all([desktopClear, idbClear]).then(() => undefined);
  }

  function supportsFileSync() {
    return typeof global.showSaveFilePicker === 'function';
  }

  function hasBoundFile() {
    return !!boundFileHandle;
  }

  function getBoundFileName() {
    return boundFileHandle ? boundFileHandle.name : '';
  }

  async function bindBackupFile(initialData) {
    if (!supportsFileSync()) {
      return { ok: false, reason: '当前浏览器不支持直接写入本地文件，请使用「导出 JSON」备份。' };
    }
    try {
      const handle = await global.showSaveFilePicker({
        suggestedName: 'fsrs-spelling-progress.json',
        types: [{ description: 'JSON 备份文件', accept: { 'application/json': ['.json'] } }]
      });
      boundFileHandle = handle;
      if (initialData) {
        const payload = Object.assign({}, initialData, { savedAt: Date.now(), version: 2 });
        await writeBoundFile(payload);
      }
      return { ok: true, name: handle.name };
    } catch (e) {
      if (e && e.name === 'AbortError') {
        return { ok: false, cancelled: true };
      }
      return { ok: false, reason: '绑定本地文件失败。' };
    }
  }

  async function writeBoundFile(data) {
    if (!boundFileHandle) return false;
    try {
      const writable = await boundFileHandle.createWritable();
      await writable.write(JSON.stringify(data, null, 2));
      await writable.close();
      return true;
    } catch (e) {
      return false;
    }
  }

  function unbindBackupFile() {
    clearTimeout(fileSyncTimer);
    boundFileHandle = null;
  }

  function save(data, onSyncStatus) {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    pendingData = null;
    pendingCallback = null;

    const payload = Object.assign({}, data, { savedAt: Date.now(), version: 2 });
    let lsOk = false;
    try {
      global.localStorage.setItem(STORE_KEY, JSON.stringify(payload));
      lsOk = true;
    } catch (e) {
      lsOk = false;
    }

    if (isDesktop()) {
      global.DesktopAPI.saveProgress(payload)
        .catch(() => ({ ok: false }))
        .then((res) => {
          if (typeof onSyncStatus === 'function') {
            onSyncStatus({
              desktop: true,
              desktopOk: !!(res && res.ok),
              lsOk,
              idbOk: true,
              idbSkipped: true,
              savedAt: payload.savedAt
            });
          }
        });
      return payload.savedAt;
    }

    const idbDone = saveIDB(payload);

    idbDone.then((idbOk) => {
      if (typeof onSyncStatus !== 'function') return;
      if (boundFileHandle) {
        onSyncStatus({ lsOk, idbOk, fileSyncing: true, savedAt: payload.savedAt });
      } else {
        onSyncStatus({ lsOk, idbOk, fileName: '', savedAt: payload.savedAt });
      }
    });

    if (boundFileHandle) {
      clearTimeout(fileSyncTimer);
      fileSyncTimer = setTimeout(() => {
        Promise.all([idbDone, writeBoundFile(payload)]).then(([idbOk, fileOk]) => {
          if (typeof onSyncStatus === 'function') {
            onSyncStatus({
              lsOk,
              idbOk,
              fileOk,
              fileName: getBoundFileName(),
              savedAt: payload.savedAt
            });
          }
        });
      }, 450);
    }

    return payload.savedAt;
  }

  function saveDebounced(data, onSyncStatus, delayMs) {
    const wait = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : 500;
    pendingData = data;
    if (typeof onSyncStatus === 'function') {
      pendingCallback = onSyncStatus;
    }
    if (debounceTimer) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      const nextData = pendingData;
      const nextCb = pendingCallback;
      debounceTimer = null;
      pendingData = null;
      pendingCallback = null;
      if (nextData !== null && nextData !== undefined) {
        save(nextData, nextCb);
      }
    }, wait);
    return true;
  }

  function flushPending(onSyncStatus) {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (pendingData === null || pendingData === undefined) {
      return null;
    }
    const nextData = pendingData;
    const nextCb = typeof onSyncStatus === 'function' ? onSyncStatus : pendingCallback;
    pendingData = null;
    pendingCallback = null;
    return save(nextData, nextCb);
  }

  global.StorageEngine = {
    STORE_KEY,
    isDesktop,
    loadDesktop,
    loadSync,
    loadIDB,
    save,
    saveDebounced,
    flushPending,
    clearAll,
    supportsFileSync,
    hasBoundFile,
    getBoundFileName,
    bindBackupFile,
    unbindBackupFile
  };
})(window);
