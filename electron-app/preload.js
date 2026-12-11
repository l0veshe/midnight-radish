const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('get-state'),
  probeAll: () => ipcRenderer.invoke('probe-all'),
  probeOne: (email) => ipcRenderer.invoke('probe-one', email),
  switchAccount: (email) => ipcRenderer.invoke('switch-account', email),
  switchBest: () => ipcRenderer.invoke('switch-best'),
  saveCurrent: () => ipcRenderer.invoke('save-current'),
  logoutAndAdd: () => ipcRenderer.invoke('logout-and-add'),
  deleteAccount: (email) => ipcRenderer.invoke('delete-account', email),
  killProcesses: () => ipcRenderer.invoke('kill-processes'),
  updateSettings: (patch) => ipcRenderer.invoke('update-settings', patch),
  windowMinimize: () => ipcRenderer.invoke('window-minimize'),
  windowMaximize: () => ipcRenderer.invoke('window-maximize'),
  windowClose: () => ipcRenderer.invoke('window-close'),
  appQuit: () => ipcRenderer.invoke('app-quit'),
  onStateUpdate: (cb) => {
    const handler = (_event, state) => cb(state);
    ipcRenderer.on('state-updated', handler);
    return () => ipcRenderer.removeListener('state-updated', handler);
  },
  onToast: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('toast', handler);
    return () => ipcRenderer.removeListener('toast', handler);
  },
});
