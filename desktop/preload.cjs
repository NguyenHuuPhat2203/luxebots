/** What the page may ask of the app around it: `luxebotsApp.show()` brings a closed window back (a notification was clicked). */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("luxebotsApp", { show: () => ipcRenderer.send("show") });
