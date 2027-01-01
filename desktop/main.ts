import { createWriteStream, mkdirSync } from "node:fs";
import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  type MenuItem,
  type MenuItemConstructorOptions,
  Notification,
  nativeImage,
  nativeTheme,
  type Session,
  session,
  shell,
  Tray,
  type UtilityProcess,
  utilityProcess,
  type WebContents,
} from "electron";
import { CORE_STOP_MS, DEFAULT_PORT } from "../src/core/defaults.ts";
import { sealFolder } from "../src/core/home.ts";
import { APP_ID, CHECKOUT_APP_ID, CORE_LISTENING, type CoreListening, ORIGIN } from "./identity.ts";

const APP_USER_MODEL_ID: string = app.isPackaged ? APP_ID : CHECKOUT_APP_ID;
const IS_MAC: boolean = process.platform === "darwin";
const ICON_FILE: string = path.join(import.meta.dirname, IS_MAC ? "icon.png" : "icon.ico");
const EXECUTABLE: string = app.getPath("exe");
const DATA_DIR: string = app.isPackaged
  ? packagedDataDir()
  : path.join(import.meta.dirname, ".cache", "data");
const LOG_FILE: string = path.join(DATA_DIR, "luxebots.log");
const CORE_KILL_MARGIN_MS: number = 3_000;
const ERROR_TAIL_CHARACTERS: number = 1_500;
const HIDDEN_FLAG: string = "--hidden";
const TITLE_BAR_HEIGHT: number = 52;
const WINDOW_BUTTONS_HEIGHT: number = 14;
const TRAY_ICON_HEIGHT_MAC: number = 20;
const THEMES: Record<"dark" | "light", { color: string; symbolColor: string }> = {
  dark: { color: "#161513", symbolColor: "#dfdacf" },
  light: { color: "#e2ddd1", symbolColor: "#383329" },
};
const PERMISSIONS: readonly string[] = ["notifications", "clipboard-sanitized-write", "fullscreen"];
const BROWSER_PARTITION: string = "persist:browser";

let mainWindow: BrowserWindow | null = null;
const traysHeldAgainstCollection: Tray[] = [];
let core: UtilityProcess | null = null;
let isQuitting: boolean = false;
let isCloseNoticeShown: boolean = false;

function packagedDataDir(): string {
  if (IS_MAC) return path.resolve(EXECUTABLE, "../../../../luxebots-data");
  return path.join(path.dirname(EXECUTABLE), "data");
}

function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function openOutside(url: string): void {
  if (isWebUrl(url)) void shell.openExternal(url);
}

function show(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function hideOnClose(window: BrowserWindow): void {
  window.on("close", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    window.hide();
    if (isCloseNoticeShown) return;
    isCloseNoticeShown = true;
    new Notification({
      title: "luxebots is still running",
      body: "The agents and your chat channels go on. Open or quit it from the icon beside the clock.",
    }).show();
  });
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    name: "main",
    windowStatePersistence: true,
    width: 1440,
    height: 900,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: "luxebots",
    icon: ICON_FILE,
    backgroundColor: THEMES.dark.color,
    titleBarStyle: "hidden",
    titleBarOverlay: { ...THEMES.dark, height: TITLE_BAR_HEIGHT },
    trafficLightPosition: { x: 18, y: (TITLE_BAR_HEIGHT - WINDOW_BUTTONS_HEIGHT) / 2 },
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.cjs"),
      plugins: true,
      webviewTag: true,
    },
  });
  window.setMenuBarVisibility(false);
  hideOnClose(window);
  void window.loadURL(ORIGIN);
  return window;
}

async function showCoreStopped(errorTail: string, exitCode: number): Promise<void> {
  const reason = errorTail.trim() || `It ended with code ${exitCode} and did not say why.`;
  const { response } = await dialog.showMessageBox({
    type: "error",
    title: "luxebots",
    message: "luxebots stopped",
    detail: `${reason}\n\nThe whole log: ${LOG_FILE}`,
    buttons: ["Start again", "Quit"],
    cancelId: 1,
  });
  if (response === 0) startCore({ keepLog: true });
  else app.quit();
}

function coreEnvironment(): NodeJS.ProcessEnv {
  const environment = {
    ...process.env,
    LUXEBOTS_HOME: process.env.LUXEBOTS_HOME || path.join(DATA_DIR, "home"),
  };
  if (!IS_MAC) return environment;
  return { ...environment, PATH: `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin` };
}

function isListening(message: unknown): message is CoreListening {
  return (
    typeof message === "object" &&
    message !== null &&
    "state" in message &&
    message.state === CORE_LISTENING
  );
}

function sendAccessKey(own: Session, key: string): void {
  own.webRequest.onBeforeSendHeaders({ urls: [`${ORIGIN}/*`] }, (request, answer) =>
    answer({ requestHeaders: { ...request.requestHeaders, authorization: `Bearer ${key}` } }),
  );
}

function showPage(): void {
  if (mainWindow) {
    void mainWindow.loadURL(ORIGIN);
    return;
  }
  mainWindow = createWindow();
  if (!process.argv.includes(HIDDEN_FLAG)) mainWindow.once("ready-to-show", show);
}

function startCore({ keepLog }: { keepLog: boolean }): void {
  const log = createWriteStream(LOG_FILE, { flags: keepLog ? "a" : "w" });
  let errorTail = "";
  const child = utilityProcess.fork(
    path.join(import.meta.dirname, "core.ts"),
    ["--port", String(DEFAULT_PORT)],
    { cwd: DATA_DIR, env: coreEnvironment(), stdio: "pipe", serviceName: "luxebots core" },
  );
  core = child;
  child.stdout?.on("data", (text: Buffer) => log.write(text));
  child.stderr?.on("data", (text: Buffer) => {
    log.write(text);
    errorTail = (errorTail + text).slice(-ERROR_TAIL_CHARACTERS);
  });
  child.on("message", (message: unknown) => {
    if (!isListening(message)) return;
    if (message.accessKey !== null) sendAccessKey(session.defaultSession, message.accessKey);
    showPage();
  });
  child.on("exit", (exitCode) => {
    core = null;
    log.end();
    if (isQuitting) app.quit();
    else void showCoreStopped(errorTail, exitCode);
  });
}

function trayMenu(): Menu {
  const startHidden = { args: [HIDDEN_FLAG] };
  return Menu.buildFromTemplate([
    { label: "Open luxebots", click: show },
    { type: "separator" },
    {
      label: "Start with Windows",
      type: "checkbox",
      visible: app.isPackaged && !IS_MAC,
      checked: app.getLoginItemSettings(startHidden).openAtLogin,
      click: (item: MenuItem): void =>
        app.setLoginItemSettings({ ...startHidden, openAtLogin: item.checked }),
    },
    { label: "Quit and stop all agents", click: (): void => app.quit() },
  ]);
}

function createTray(): Tray {
  const icon = IS_MAC
    ? nativeImage.createFromPath(ICON_FILE).resize({ height: TRAY_ICON_HEIGHT_MAC })
    : ICON_FILE;
  const tray = new Tray(icon);
  tray.setToolTip("luxebots");
  tray.setContextMenu(trayMenu());
  tray.on("click", show);
  return tray;
}

function fenceBrowser(): void {
  const web = session.fromPartition(BROWSER_PARTITION);
  web.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
  web.setPermissionCheckHandler(() => false);
  const urls = ["127.0.0.1", "localhost", "[::1]"].map(
    (host) => `http://${host}:${DEFAULT_PORT}/*`,
  );
  web.webRequest.onBeforeRequest({ urls }, (_request, answer) => answer({ cancel: true }));
}

function mayUse(permission: string, from: string): boolean {
  return PERMISSIONS.includes(permission) && URL.parse(from)?.origin === ORIGIN;
}

function grantPagePermissions(own: Session): void {
  own.setPermissionRequestHandler((_page, permission, answer, details) =>
    answer(mayUse(permission, details.requestingUrl)),
  );
  own.setPermissionCheckHandler((_page, permission, from) => mayUse(permission, from));
}

function fenceNavigation(page: WebContents): void {
  const isBesideChat = page.getType() === "webview";
  page.setWindowOpenHandler(({ url }) => {
    if (!isBesideChat) openOutside(url);
    else if (isWebUrl(url)) page.loadURL(url).catch(reportLoadShownByPane);
    return { action: "deny" };
  });
  page.on("will-navigate", (event) => {
    const isAllowed = isBesideChat ? isWebUrl(event.url) : URL.parse(event.url)?.origin === ORIGIN;
    if (isAllowed) return;
    event.preventDefault();
    if (!isBesideChat) openOutside(event.url);
  });
}

function reportLoadShownByPane(error: unknown): void {
  console.warn(`a page beside the chat did not load: ${String(error)}`);
}

function fencePage(page: WebContents): void {
  fenceNavigation(page);
  page.on("will-attach-webview", (event, preferences, parameters) => {
    delete preferences.preload;
    Object.assign(preferences, { nodeIntegration: false, contextIsolation: true, sandbox: true });
    if (parameters.partition !== BROWSER_PARTITION || !isWebUrl(parameters.src)) {
      event.preventDefault();
    }
  });
}

function installKeyboardMenus(): void {
  const menus: MenuItemConstructorOptions[] = [{ role: "editMenu" }, { role: "viewMenu" }];
  if (IS_MAC) menus.unshift({ role: "appMenu" });
  Menu.setApplicationMenu(Menu.buildFromTemplate(menus));
}

function applyTheme(name: unknown): void {
  const theme = name === "light" ? "light" : "dark";
  nativeTheme.themeSource = theme;
  mainWindow?.setBackgroundColor(THEMES[theme].color);
  if (!IS_MAC) mainWindow?.setTitleBarOverlay({ ...THEMES[theme], height: TITLE_BAR_HEIGHT });
}

async function pickFolder(): Promise<string | null> {
  if (!mainWindow) return null;
  const picked = await dialog.showOpenDialog(mainWindow, {
    title: "Add a project",
    properties: ["openDirectory", "createDirectory"],
  });
  return picked.filePaths[0] ?? null;
}

function registerStartMenuShortcut(): void {
  Notification.isSupported();
}

function startApp(): void {
  nativeTheme.themeSource = "dark";
  installKeyboardMenus();
  grantPagePermissions(session.defaultSession);
  fenceBrowser();
  ipcMain.on("show", show);
  ipcMain.on("theme", (_event, name: unknown) => applyTheme(name));
  ipcMain.handle("pickFolder", pickFolder);
  registerStartMenuShortcut();
  traysHeldAgainstCollection.push(createTray());
  startCore({ keepLog: false });
}

function refuseTranslocatedCopy(): void {
  if (!EXECUTABLE.includes("/AppTranslocation/")) return;
  dialog.showErrorBox(
    "luxebots cannot keep its data here",
    "macOS opened a read-only copy of luxebots, as it does with an app that was just downloaded.\n\n" +
      "Once, open Terminal, type\n\nxattr -dr com.apple.quarantine \n\n" +
      "with a space at the end, drag the luxebots-portable folder into the window and press Return. Then open luxebots again.",
  );
  app.exit(1);
}

function stopCoreBeforeQuit(event: { preventDefault(): void }): void {
  isQuitting = true;
  if (!core) return;
  event.preventDefault();
  mainWindow?.hide();
  core.postMessage("stop");
  setTimeout(() => core?.kill(), CORE_STOP_MS + CORE_KILL_MARGIN_MS);
}

function saveDownloadsUnderTheirName(created: Session): void {
  created.on("will-download", (_event, item) =>
    item.setSaveDialogOptions({ title: "Save as", defaultPath: item.getFilename() }),
  );
}

function keepRunningWithoutWindows(): void {}

refuseTranslocatedCopy();
mkdirSync(DATA_DIR, { recursive: true });
const dataLeftOpen: string | null = sealFolder(DATA_DIR);
if (dataLeftOpen !== null) {
  console.error(`luxebots: ${DATA_DIR} stays readable by other accounts: ${dataLeftOpen}`);
}
app.setPath("userData", path.join(DATA_DIR, "window"));
if (!IS_MAC) app.setAppUserModelId(APP_USER_MODEL_ID);
if (app.requestSingleInstanceLock()) {
  app.on("second-instance", show);
  app.on("activate", show);
  app.on("window-all-closed", keepRunningWithoutWindows);
  app.on("web-contents-created", (_event, page) => fencePage(page));
  app.on("session-created", saveDownloadsUnderTheirName);
  app.on("before-quit", stopCoreBeforeQuit);
  void app.whenReady().then(startApp);
} else {
  app.quit();
}
