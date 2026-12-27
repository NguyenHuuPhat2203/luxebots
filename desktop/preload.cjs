/** What the page may ask of the app around it (`web/src/desktop.ts` says what each is for). */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("luxebotsApp", {
  show: () => ipcRenderer.send("show"),
  pickFolder: () => ipcRenderer.invoke("pickFolder"),
  theme: (name) => ipcRenderer.send("theme", name),
});
