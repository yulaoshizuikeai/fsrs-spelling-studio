'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('DesktopAPI', {
  isDesktop: true,
  loadProgress: () => ipcRenderer.invoke('desktop:load-progress'),
  saveProgress: (data) => ipcRenderer.invoke('desktop:save-progress', data),
  clearProgress: () => ipcRenderer.invoke('desktop:clear-progress'),
  getDataDir: () => ipcRenderer.invoke('desktop:get-data-dir'),
  openDataFolder: () => ipcRenderer.invoke('desktop:open-data-folder'),
  exportJson: (data) => ipcRenderer.invoke('desktop:export-json', data),
  importJson: () => ipcRenderer.invoke('desktop:import-json'),
  setTitleBarTheme: (opts) => ipcRenderer.invoke('desktop:set-theme-overlay', opts),
  getAudio: (word, accent) => ipcRenderer.invoke('desktop:get-audio', { word, accent }),
  getAudioCacheStats: () => ipcRenderer.invoke('desktop:get-audio-cache-stats'),
  clearAudioCache: () => ipcRenderer.invoke('desktop:clear-audio-cache')
});
