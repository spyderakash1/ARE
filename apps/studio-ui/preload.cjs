const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("studio", {
  selectFile: () => ipcRenderer.invoke("studio:select-file"),
  selectDirectory: () => ipcRenderer.invoke("studio:select-directory"),
});
