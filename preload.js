const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopAPI', {
  isElectron: true,
  listSources: () => ipcRenderer.invoke('desktop:list-sources'),
  selectSource: (id) => ipcRenderer.send('desktop:select-source', id),
});
