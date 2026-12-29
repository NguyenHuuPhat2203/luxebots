/**
 * luxebots as a desktop app: its window, its icon beside the clock, and the core (`core.ts`,
 * the same server `npm start` runs) in a process of its own, so a busy core never freezes the
 * window. Closing the window hides it: the agents and the chat channels go on until Quit.
 * What it keeps is in `DATA`, beside the program: neither an update nor an uninstall touches it.
 */
import { createWriteStream, mkdirSync } from "node:fs";
import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  Notification,
  nativeImage,
  nativeTheme,
  session,
  shell,
  Tray,
  type UtilityProcess,
  utilityProcess,
  type WebContents,
} from "electron";

/** What the installer registers the app as; Windows shows no notification of a program under another name. A checkout has
 *  one of its own: the shortcut Electron writes for it goes stale with it, and would blank the installed app's icon. */
const APP_ID = app.isPackaged ? "dev.luxebots.app" : "dev.luxebots.dev";
const PORT = 8765; // VS Code and the terminal chat look for luxebots here
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MAC = process.platform === "darwin";
const ICON = path.join(import.meta.dirname, MAC ? "icon.png" : "icon.ico");
const EXE = app.getPath("exe");
/** In the program's own folder; on macOS beside `luxebots.app`, whose signature a file inside would break. */
const PACKAGED = MAC
  ? path.resolve(EXE, "../../../../luxebots-data")
  : path.join(path.dirname(EXE), "data");
const DATA = app.isPackaged ? PACKAGED : path.join(import.meta.dirname, ".cache", "data");
const LOG = path.join(DATA, "luxebots.log");
/** How long the core gets to stop its agents on Quit; it gives up by itself after 5 s. */
const STOP_MS = 8000;
/** Started with Windows: no window, only the icon beside the clock. */
const HIDDEN = "--hidden";
/** The page's bar is the window's title bar: its height, and the colours of Windows' own buttons on it (`--bg` and
 *  `--muted` of the page's two themes). */
const BAR = 52;
const THEMES = {
  dark: { color: "#161513", symbolColor: "#dfdacf" },
  light: { color: "#e2ddd1", symbolColor: "#383329" },
};
/** What the page may use of what a browser asks its user for. */
const PERMISSIONS = ["notifications", "clipboard-sanitized-write", "fullscreen"];
/** The web pages opened beside the chat: their own cookies and storage, none of luxebots' (`ui/src/components/BrowserPane.tsx`). */
const BROWSER = "persist:browser";
const isWeb = (url: string) => /^https?:\/\//i.test(url);

let win: BrowserWindow | null = null;
let tray: Tray | null = null; // kept here: a tray icon nobody holds is taken away
let core: UtilityProcess | null = null;
let leaving = false;
let told = false; // the note that a closed window is not the end, once a run

/** A page of the web opens in the user's browser; nothing else a page names is started. */
function openOutside(url: string): void {
  if (isWeb(url)) void shell.openExternal(url);
}

function show(): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    name: "main",
    windowStatePersistence: true,
    width: 1440,
    height: 900,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: "luxebots",
    icon: ICON,
    backgroundColor: THEMES.dark.color,
    titleBarStyle: "hidden",
    titleBarOverlay: { ...THEMES.dark, height: BAR },
    trafficLightPosition: { x: 18, y: (BAR - 14) / 2 }, // macOS' own buttons, in the middle of the bar
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.cjs"),
      plugins: true, // Chromium's own PDF viewer, for the Canvas
      webviewTag: true, // the web pages beside the chat; `guard` says what one may be
    },
  });
  w.setMenuBarVisibility(false);
  w.on("close", (e) => {
    if (leaving) return;
    e.preventDefault();
    w.hide();
    if (told) return;
    told = true;
    new Notification({
      title: "luxebots is still running",
      body: "The agents and your chat channels go on. Open or quit it from the icon beside the clock.",
    }).show();
  });
  void w.loadURL(ORIGIN);
  return w;
}

/** The core stopped by itself: why, as it said it, and what to do now. */
async function fell(said: string, code: number): Promise<void> {
  const { response } = await dialog.showMessageBox({
    type: "error",
    title: "luxebots",
    message: "luxebots stopped",
    detail: `${said.trim() || `It ended with code ${code} and did not say why.`}\n\nThe whole log: ${LOG}`,
    buttons: ["Start again", "Quit"],
    cancelId: 1,
  });
  if (response === 0) startCore();
  else app.quit();
}

/** What the core starts with. A Mac app gets no PATH of the human's shell: Homebrew's folders are where their tools are. */
function coreEnv(): NodeJS.ProcessEnv {
  const env = {
    ...process.env,
    LUXEBOTS_HOME: process.env.LUXEBOTS_HOME || path.join(DATA, "home"),
  };
  return MAC ? { ...env, PATH: `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin` } : env;
}

function startCore(): void {
  const log = createWriteStream(LOG);
  let said = ""; // the end of its errors, for `fell`
  const child = utilityProcess.fork(
    path.join(import.meta.dirname, "core.ts"),
    ["--port", String(PORT), "--app"],
    {
      cwd: DATA,
      env: coreEnv(),
      stdio: "pipe",
      serviceName: "luxebots core",
    },
  );
  core = child;
  child.stdout?.on("data", (text: Buffer) => log.write(text));
  child.stderr?.on("data", (text: Buffer) => {
    log.write(text);
    said = (said + text).slice(-1500);
  });
  // the one thing it sends: it listens
  child.on("message", () => {
    if (win) return void win.loadURL(ORIGIN);
    win = createWindow();
    if (!process.argv.includes(HIDDEN)) win.once("ready-to-show", show);
  });
  child.on("exit", (code) => {
    core = null;
    log.end();
    if (leaving) app.quit();
    else void fell(said, code);
  });
}

function trayMenu(): Menu {
  const start = { args: [HIDDEN] };
  return Menu.buildFromTemplate([
    { label: "Open luxebots", click: show },
    { type: "separator" },
    {
      label: "Start with Windows",
      type: "checkbox",
      visible: app.isPackaged && !MAC,
      checked: app.getLoginItemSettings(start).openAtLogin,
      click: (item) => app.setLoginItemSettings({ ...start, openAtLogin: item.checked }),
    },
    { label: "Quit and stop all agents", click: () => app.quit() },
  ]);
}

/** What a page of the web may do beside the chat: nothing it would ask a browser's user for, and never reach luxebots. */
function fenceBrowser(): void {
  const web = session.fromPartition(BROWSER);
  web.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
  web.setPermissionCheckHandler(() => false);
  const urls = ["127.0.0.1", "localhost", "[::1]"].map((host) => `http://${host}:${PORT}/*`);
  web.webRequest.onBeforeRequest({ urls }, (_request, answer) => answer({ cancel: true }));
}

/** Where a page may go: luxebots' own window stays on luxebots, a page opened beside the chat anywhere on the web. */
function guard(page: WebContents): void {
  const web = page.getType() === "webview";
  page.setWindowOpenHandler(({ url }) => {
    if (!web) openOutside(url);
    else if (isWeb(url)) page.loadURL(url).catch(() => {}); // the pane says why it did not load
    return { action: "deny" };
  });
  page.on("will-navigate", (e) => {
    if (web ? isWeb(e.url) : URL.parse(e.url)?.origin === ORIGIN) return;
    e.preventDefault();
    if (!web) openOutside(e.url);
  });
  page.on("will-attach-webview", (e, prefs, params) => {
    delete prefs.preload;
    Object.assign(prefs, { nodeIntegration: false, contextIsolation: true, sandbox: true });
    if (params.partition !== BROWSER || !isWeb(params.src)) e.preventDefault();
  });
}

function start(): void {
  nativeTheme.themeSource = "dark"; // the dialogs and menus, like the page's default theme
  // never shown on Windows; it is what makes the zoom, reload and full-screen keys work
  const menus: MenuItemConstructorOptions[] = [{ role: "editMenu" }, { role: "viewMenu" }];
  if (MAC) menus.unshift({ role: "appMenu" }); // shown there, and the first one is the app's own
  Menu.setApplicationMenu(Menu.buildFromTemplate(menus));
  const mayUse = (permission: string, from: string) =>
    PERMISSIONS.includes(permission) && URL.parse(from)?.origin === ORIGIN;
  session.defaultSession.setPermissionRequestHandler((_page, permission, answer, details) =>
    answer(mayUse(permission, details.requestingUrl)),
  );
  session.defaultSession.setPermissionCheckHandler((_page, permission, from) =>
    mayUse(permission, from),
  );
  fenceBrowser();
  ipcMain.on("show", show);
  ipcMain.on("theme", (_event, name: unknown) => {
    const theme = name === "light" ? "light" : "dark";
    nativeTheme.themeSource = theme;
    win?.setBackgroundColor(THEMES[theme].color);
    if (!MAC) win?.setTitleBarOverlay({ ...THEMES[theme], height: BAR });
  });
  ipcMain.handle("pickFolder", async () => {
    if (!win) return null;
    const picked = await dialog.showOpenDialog(win, {
      title: "Add a project",
      properties: ["openDirectory", "createDirectory"],
    });
    return picked.filePaths[0] ?? null;
  });
  // asked for what it does: Electron points its Start menu shortcut at this program, wherever it was moved. The taskbar takes
  // its icon from that shortcut, and a blank page from one whose program is gone.
  Notification.isSupported();
  tray = new Tray(MAC ? nativeImage.createFromPath(ICON).resize({ height: 20 }) : ICON);
  tray.setToolTip("luxebots");
  tray.setContextMenu(trayMenu());
  tray.on("click", show);
  startCore();
}

// macOS runs a downloaded app from a read-only copy elsewhere until its human lets it go
if (EXE.includes("/AppTranslocation/")) {
  dialog.showErrorBox(
    "luxebots cannot keep its data here",
    "macOS opened a read-only copy of luxebots, as it does with an app that was just downloaded.\n\n" +
      "Once, open Terminal, type\n\nxattr -dr com.apple.quarantine \n\n" +
      "with a space at the end, drag the luxebots-portable folder into the window and press Return. Then open luxebots again.",
  );
  app.exit(1);
}
mkdirSync(DATA, { recursive: true });
app.setPath("userData", path.join(DATA, "window"));
if (!MAC) app.setAppUserModelId(APP_ID);
if (app.requestSingleInstanceLock()) {
  app.on("second-instance", show);
  app.on("activate", show); // its icon in macOS' Dock
  app.on("window-all-closed", () => {}); // the icon beside the clock keeps it alive
  app.on("web-contents-created", (_event, page) => guard(page));
  app.on("session-created", (made) =>
    made.on("will-download", (_event, item) =>
      // its title is else the file's address: `blob:http://127.0.0.1…` for what the page made itself
      item.setSaveDialogOptions({ title: "Save as", defaultPath: item.getFilename() }),
    ),
  );
  app.on("before-quit", (e) => {
    leaving = true;
    if (!core) return;
    e.preventDefault(); // again once the core has stopped its agents
    win?.hide();
    core.postMessage("stop");
    setTimeout(() => core?.kill(), STOP_MS);
  });
  void app.whenReady().then(start);
} else {
  app.quit(); // the one that runs shows its window
}
