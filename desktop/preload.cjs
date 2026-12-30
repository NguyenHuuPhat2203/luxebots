const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("luxebotsApp", {
  show: () => ipcRenderer.send("show"),
  pickFolder: () => ipcRenderer.invoke("pickFolder"),
  theme: (name) => ipcRenderer.send("theme", name),
});
