// The Electron app: one window, and a hub that runs as a separate program.
import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, Menu, type MenuItemConstructorOptions, app, dialog, ipcMain, session, shell } from 'electron';
import { HubClient } from '../client/hub-client.ts';
import { socketPath } from '../shared/paths.ts';
import { DEFAULT_THEME, THEMES } from '../window/themes.ts';
import { METHODS, type Method, type Methods } from '../shared/protocol.ts';

const PAGE = join(import.meta.dirname, '../window/index.html');
const PAGE_URL = pathToFileURL(PAGE).href;
const HUB = join(import.meta.dirname, '../hub/hub.mjs');

/** For the tests: never take the keyboard from the person who works on this Mac. */
const IN_BACKGROUND = process.env.POLYMANDER_BACKGROUND === '1';

const MAC = process.platform === 'darwin';

let window: BrowserWindow | null = null;
let hub: Promise<HubClient> | null = null;
let projects = '';
let hubProcess: ChildProcess | null = null;
let quitting = false;

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function toWindow(channel: string, value: unknown): void {
  if (window && !window.isDestroyed()) window.webContents.send(channel, value);
}

/** Connects to a running hub, or starts one. */
function useHub(): Promise<HubClient> {
  hub ??= openHub().catch((e: unknown) => { hub = null; throw e; });
  return hub;
}

async function openHub(): Promise<HubClient> {
  const path = socketPath();
  let client = await HubClient.open(path).catch(noHub);
  if (!client) {
    let problem = '';
    // Electron can run as plain Node.js, so users do not need Node.js to use the app.
    const child = spawn(process.execPath, [HUB, '--with-app'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'ignore', 'pipe'] });
    hubProcess = child;
    child.on('error', (e) => { problem = e.message; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { problem = (problem + d).slice(-2000); });
    const ended = (): boolean => child.exitCode !== null || child.signalCode !== null;
    for (let i = 0; i < 200 && !client && !ended(); i++) {
      await pause(50);
      client = await HubClient.open(path).catch(noHub);
    }
    // Ours ends at once when another hub was a moment faster, and then that one is the right one.
    client ??= await HubClient.open(path).catch(noHub);
    if (!client) throw new Error(`The hub did not start. ${problem}`.trim());
  }
  client.onEvent = (e) => {
    if (e.event === 'settings') markTheme(e.data.theme);
    toWindow('event', e);
  };
  void client.call('getState', {}).then((s) => { projects = s.projects; markTheme(s.settings.theme); }, () => {});
  client.onClose = () => {
    hub = null;
    if (!quitting) toWindow('hub', 'gone');
  };
  return client;
}

/** Only a missing hub means "start one". Any other problem, such as a version mismatch, is shown. */
function noHub(e: NodeJS.ErrnoException): null {
  if (e.code === 'ENOENT' || e.code === 'ECONNREFUSED') return null;
  throw e;
}

ipcMain.handle('call', async (event, method: Method, params: Methods[Method]['params']) => {
  if (event.senderFrame?.url !== PAGE_URL || !METHODS.includes(method)) throw new Error('Not allowed');
  try {
    const result = await (await useHub()).call(method, params);
    if (method === 'startSignIn') {
      // The address can hold a sign-in hint, so it goes to the browser and never to the page.
      const { url } = result as Methods['startSignIn']['result'];
      await openOutside(url);
      return { result: null };
    }
    return { result };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
});

ipcMain.handle('open', async (event, url: string) => {
  if (event.senderFrame?.url === PAGE_URL) await openOutside(url);
});

ipcMain.handle('pickFolder', async (event) => {
  if (event.senderFrame?.url !== PAGE_URL || !window) return null;
  const { filePaths } = await dialog.showOpenDialog(window, { title: 'Choose the folder that Claude Code works in', message: 'Choose the folder that Claude Code works in', buttonLabel: 'Open', ...(projects && { defaultPath: projects }), properties: ['openDirectory', 'createDirectory'] });
  return filePaths[0] ?? null;
});

async function openOutside(url: string): Promise<void> {
  if (new URL(url).protocol === 'https:') await shell.openExternal(url);
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1280, height: 800, minWidth: 640, minHeight: 400,
    title: 'Polymander', backgroundColor: '#000000', show: false,
    // A Mac takes the icon from the app itself.
    ...(!MAC && { icon: join(import.meta.dirname, 'icon.png') }),
    webPreferences: { preload: join(import.meta.dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true },
  });
  window.once('ready-to-show', () => (IN_BACKGROUND ? window?.showInactive() : window?.show()));
  window.on('closed', () => { window = null; });
  window.webContents.on('context-menu', (_e, params) => showContextMenu(params));
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (e) => e.preventDefault());
  void window.loadFile(PAGE);
}

/** Ticks the current theme in the menu. */
function markTheme(theme: string): void {
  const item = Menu.getApplicationMenu()?.getMenuItemById(`theme-${THEMES[theme] ? theme : DEFAULT_THEME}`);
  if (item) item.checked = true;
}

/** The right-click menu. Without it, Electron shows none. */
function showContextMenu(p: Electron.ContextMenuParams): void {
  if (!window) return;
  const items: MenuItemConstructorOptions[] = [
    ...(p.isEditable ? [{ role: 'cut', enabled: p.editFlags.canCut } as const] : []),
    { role: 'copy', enabled: p.editFlags.canCopy && (p.isEditable || p.selectionText.length > 0) },
    ...(p.isEditable ? [{ role: 'paste', enabled: p.editFlags.canPaste } as const] : []),
    { type: 'separator' },
    p.isEditable ? { role: 'selectAll' } : { label: 'Select Whole Chat', click: () => toWindow('action', 'selectChat') },
  ];
  Menu.buildFromTemplate(items).popup({ window });
}

function createMenu(): void {
  // The window sees keys before the menu does and handles them, so the menu mostly serves the mouse.
  const act = (label: string, action: string, accelerator?: string): MenuItemConstructorOptions =>
    ({ label, ...(accelerator && { accelerator }), click: () => toWindow('action', action) });
  const key = MAC ? 'Command' : 'Control';
  const move = MAC ? 'Alt+Command' : 'Alt+Shift';
  const line: MenuItemConstructorOptions = { type: 'separator' };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    MAC ? { role: 'appMenu', submenu: [
      { role: 'about' }, line, act('Settings...', 'settings', 'Command+,'), act('Models on This Computer...', 'local'), line,
      { role: 'services' }, line, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, line, { role: 'quit' },
    ] } : { label: 'File', submenu: [
      act('Settings...', 'settings', 'Control+,'), act('Models on This Computer...', 'local'), line, { role: 'about' }, { role: 'quit', accelerator: 'Control+Q' },
    ] },
    { label: 'Chat', submenu: [
      act('New Chat', 'new', `${key}+N`), act('Open Beside...', 'beside', `${key}+3`), act('Change Model...', 'model', `${key}+2`), act('Open Claude Code...', 'code', `${key}+4`), line,
      act('Stop Reply', 'stop', `${key}+.`), line, act('Hide Chat Panel', 'hidePane', `${key}+W`), act('Delete Chat or Close Claude Code...', 'delete'),
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Theme', submenu: Object.entries(THEMES).map(([id, t]): MenuItemConstructorOptions => ({
        id: `theme-${id}`, label: t.label, type: 'radio', checked: id === DEFAULT_THEME,
        click: () => { void useHub().then((h) => h.call('setSettings', { theme: id })).catch(() => {}); },
      })) }, line,
      act('Hide or Show List', 'list', `${key}+0`), act('Move Divider Left', 'narrower', `${move}+Left`), act('Move Divider Right', 'wider', `${move}+Right`), line,
      { role: 'togglefullscreen' }, { role: 'toggleDevTools' },
    ] },
    ...(MAC ? [{ role: 'windowMenu', submenu: [{ role: 'minimize' }, { role: 'zoom' }, line, { role: 'front' }] } satisfies MenuItemConstructorOptions] : []),
    { role: 'help', submenu: [act('Polymander Help', 'help', `${key}+1`)] },
  ]));
}

app.setName('Polymander');
if (IN_BACKGROUND && MAC) app.setActivationPolicy('accessory');
if (process.env.POLYMANDER_HOME) app.setPath('userData', join(process.env.POLYMANDER_HOME, 'window'));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return createWindow();
    window.show();
    window.focus();
  });
  app.on('activate', () => { if (!window) createWindow(); });
  // Closing the window leaves the app and its replies running, as Mac apps do. Elsewhere there would be no way back to it.
  app.on('window-all-closed', () => { if (!MAC) app.quit(); });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', (e) => {
    const child = hubProcess;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    // Give the hub a moment to save replies that are still being written.
    e.preventDefault();
    hubProcess = null;
    const done = (): void => app.exit(0);
    child.once('exit', done);
    setTimeout(done, 3000);
    child.kill('SIGTERM');
  });
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
    // A packaged app has its icon already. Started from the source, it would show Electron's.
    if (!app.isPackaged) app.dock?.setIcon(join(import.meta.dirname, 'icon.png'));
    createMenu();
    createWindow();
    useHub().catch((e: unknown) => dialog.showErrorBox('Polymander could not start its hub', e instanceof Error ? e.message : String(e)));
  });
}
