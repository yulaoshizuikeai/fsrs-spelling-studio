'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('DesktopAPI', {
  isDesktop: true,
  platform: process.platform,
  pathSep: process.platform === 'win32' ? '\\' : '/',
  loadProgress: () => ipcRenderer.invoke('desktop:load-progress'),
  saveProgress: (data) => ipcRenderer.invoke('desktop:save-progress', data),
  clearProgress: () => ipcRenderer.invoke('desktop:clear-progress'),
  getDataDir: () => ipcRenderer.invoke('desktop:get-data-dir'),
  openDataFolder: () => ipcRenderer.invoke('desktop:open-data-folder'),
  exportJson: (data) => ipcRenderer.invoke('desktop:export-json', data),
  importJson: () => ipcRenderer.invoke('desktop:import-json'),
  exportFile: (opts) => ipcRenderer.invoke('desktop:export-file', opts),
  importTextFile: (opts) => ipcRenderer.invoke('desktop:import-text-file', opts),
  setTitleBarTheme: (opts) => ipcRenderer.invoke('desktop:set-theme-overlay', opts),
  getAudio: (word, accent) => ipcRenderer.invoke('desktop:get-audio', { word, accent }),
  getAudioCacheStats: () => ipcRenderer.invoke('desktop:get-audio-cache-stats'),
  clearAudioCache: () => ipcRenderer.invoke('desktop:clear-audio-cache'),
  prefetchAudioBatch: (opts) => ipcRenderer.invoke('desktop:prefetch-audio-batch', opts),
  cancelAudioPrefetch: () => ipcRenderer.invoke('desktop:cancel-audio-prefetch'),
  onAudioPrefetchProgress: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('desktop:audio-prefetch-progress', listener);
    return () => ipcRenderer.removeListener('desktop:audio-prefetch-progress', listener);
  }
});
