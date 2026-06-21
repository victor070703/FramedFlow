const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // Retorna o caminho real do arquivo no disco
  getPathForFile: (file) => webUtils.getPathForFile(file),

  // Detecta qual encoder de hardware está disponível
  detectEncoder: () => ipcRenderer.invoke('detect-encoder'),

  // Exporta o vídeo via FFmpeg
  exportVideo: (params) => ipcRenderer.invoke('export-video', params),

  // Recebe progresso em tempo real
  onExportProgress: (cb) => {
    ipcRenderer.on('export-progress', (_event, data) => cb(data));
    return () => ipcRenderer.removeAllListeners('export-progress');
  },
});
