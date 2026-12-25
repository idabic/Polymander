// The window: a list panel, one or more chat panels, a command line and the function keys.
// It shows what the hub sends and keeps nothing of its own except unsent text.
import type { HubEvent } from '../shared/protocol.ts';
import type { Account, ChatSummary, Layout, Message, ModelRef, Settings, TerminalInfo } from '../shared/types.ts';
import { accountChanged, chooseChat, chooseFolder, chooseModel, closeDialog, confirmClose, confirmDelete, dialogOpen, planNotice, setHome, showHelp, showSettings } from './dialogs.ts';
import { type Direction, isArrow, nextStop } from './arrows.ts';
import { button, byId, chatCost, h, markdown, messageCost } from './dom.ts';
import { bridge, call } from './hub.ts';
import { INSTALL_PAGE, focusTerminal, forgetTerminal, forgetTerminals, recolourTerminals, screenFor, terminalOutput } from './terminals.ts';
import { localChanged, showLocalModels } from './local-dialog.ts';
import { isShortcut, onMac } from './platform.ts';
import { themeButton } from './theme-menu.ts';
import { applyTheme } from './themes.ts';

const MOST_PANES = 8;
const NARROWEST = 140;

const work = byId('work');
const text = byId('text') as HTMLTextAreaElement;

const accounts = new Map<string, Account>();
const chats = new Map<string, ChatSummary>();
const terminals = new Map<string, TerminalInfo>();
const messages = new Map<string, Message[]>();
const drafts = new Map<string | null, string>();
let settings: Settings = { theme: 'blue', defaultModel: null, layout: null };
let layout: Layout = { listWidth: 40, listHidden: false, panes: [{ chatId: null, size: 1 }] };

/** The chat panel that the command line writes to. */
let selected = 0;
/** Whether the arrow keys act on the list or on the selected chat panel. */
let inList = true;
/** The chat under the bar in the list. */
let cursor: string | null = null;

/** A line of the list: a chat, or a Claude Code panel. */
interface Entry { id: string; title: string; model: string; state: string; stateLabel: string; cost: string; updatedAt: number }
/** The folder that Claude Code starts in when the user chooses no other. */
let projects = '';
const TERMINAL_STATES: Record<TerminalInfo['state'], string> = { running: 'open', ended: 'ended', missing: 'not installed', installing: 'installing' };
const sorted = (): Entry[] => [
  ...[...chats.values()].map((c) => ({ id: c.id, title: c.title, model: c.modelLabel, state: c.state, stateLabel: STATES[c.state], cost: chatCost(c), updatedAt: c.updatedAt })),
  ...[...terminals.values()].map((t) => ({ id: t.id, title: t.name, model: 'Claude Code', state: t.state, stateLabel: TERMINAL_STATES[t.state], cost: '-', updatedAt: t.updatedAt })),
].sort((a, b) => b.updatedAt - a.updatedAt);
const exists = (id: string): boolean => chats.has(id) || terminals.has(id);
const terminalIn = (pane: number): TerminalInfo | null => terminals.get(layout.panes[pane]?.chatId ?? '') ?? null;
const selectedId = (): string | null => layout.panes[selected]?.chatId ?? null;
const chatIn = (pane: number): ChatSummary | null => chats.get(layout.panes[pane]?.chatId ?? '') ?? null;
const selectedChat = (): ChatSummary | null => chatIn(selected);

/** Puts the keyboard where the user works: in the terminal when one is active, or else in the command line. */
function focusHome(): void {
  const terminal = inList ? null : terminalIn(selected);
  focusTerminal(terminal?.id ?? null);
  if (!terminal) text.focus();
}

// Notices and errors

let noticeTimer = 0;
function notice(message: string): void {
  const el = byId('notice');
  el.textContent = message;
  el.hidden = !message;
  clearTimeout(noticeTimer);
  if (message) noticeTimer = window.setTimeout(() => notice(''), 10_000);
}
const run = (job: Promise<unknown>): void => { job.catch((e: unknown) => notice(e instanceof Error ? e.message : String(e))); };

// Drawing

function drawAll(): void {
  drawBar();
  drawWork();
  drawCommand();
}

/** Runs a redraw that replaces buttons, and leaves the keyboard on the same button. */
function keepFocus(box: HTMLElement, redraw: () => void): void {
  const at = [...box.querySelectorAll('button')].indexOf(document.activeElement as HTMLButtonElement);
  redraw();
  if (at >= 0) box.querySelectorAll('button')[at]?.focus();
}

/** Only the first button changes. A redraw for anything else would close an open Theme menu. */
let barFor: boolean | null = null;
function drawBar(): void {
  if (barFor === layout.listHidden) return;
  barFor = layout.listHidden;
  keepFocus(byId('bar'), () => byId('bar').replaceChildren(
    h('img', { class: 'logo', src: 'logo.png', alt: '' }),
    h('strong', {}, 'Polymander'),
    h('div', { class: 'right' },
      button(layout.listHidden ? 'Show list' : 'Hide list', () => act('list')),
      button('Open beside', () => act('beside')),
      button('Claude Code', () => act('code')),
      themeButton(() => settings.theme, (id) => { run(call('setSettings', { theme: id })); focusHome(); }))));
}

interface PaneView { root: HTMLElement; title: HTMLElement; path: HTMLElement; body: HTMLElement; log: HTMLElement; foot: HTMLElement; shown: Map<string, HTMLElement> }
let views: PaneView[] = [];
let listView: { root: HTMLElement; path: HTMLElement; body: HTMLElement; foot: HTMLElement } | null = null;

/** Rebuilds the panels. Needed only when the number of panels or the chat in one of them changes. */
function drawWork(): void {
  const parts: HTMLElement[] = [];
  listView = null;
  if (!layout.listHidden) {
    const path = h('div', { class: 'path cut' });
    const body = h('div', { class: 'body', 'data-stop': 'list' });
    const foot = h('div', { class: 'foot' });
    const root = h('section', { class: 'panel', id: 'list', 'aria-label': 'Chats', onmousedown: (e: MouseEvent) => { if (e.button === 0) choosePanel('list'); } },
      h('div', { class: 'top' }, h('strong', { class: 'cut' }, 'Chats'), button('New', () => act('new'))), path, body, foot);
    listView = { root, path, body, foot };
    parts.push(root);
  }
  views = layout.panes.map((_, i) => {
    const title = h('strong', { class: 'cut' });
    const path = h('div', { class: 'path cut' });
    const log = h('div', { class: 'log' });
    const body = h('div', { class: 'body', 'data-stop': String(i) }, log);
    const foot = h('div', { class: 'foot' });
    const root = h('section', { class: 'panel pane', onmousedown: (e: MouseEvent) => { if (e.button === 0) choosePanel(i); } },
      h('div', { class: 'top' }, title,
        !terminalIn(i) && button('Model', () => { choosePanel(i); act('model'); }),
        terminalIn(i) && button('Close', () => { choosePanel(i); act('delete'); }),
        layout.panes.length > 1 && button('Hide', () => hidePane(i))),
      path, body, foot);
    parts.push(root);
    return { root, title, path, body, log, foot, shown: new Map() };
  });
  work.replaceChildren(...parts.flatMap((p, i) => (i ? [divider(i - 1), p] : [p])));
  sizePanels();
  drawList();
  views.forEach((v, i) => { drawPane(i); v.body.scrollTop = v.body.scrollHeight; });
  drawSelection();
}

function drawSelection(): void {
  listView?.root.classList.toggle('active', inList);
  views.forEach((v, i) => v.root.classList.toggle('active', !inList && i === selected));
  views.forEach((v, i) => v.root.classList.toggle('target', i === selected));
}

const STATES: Record<ChatSummary['state'], string> = { idle: 'ready', writing: 'writing', error: 'problem' };

/** Whether the user has selected text in this part of the page. A redraw would take the selection away. */
function selectedIn(el: Node | undefined): boolean {
  const s = getSelection();
  return Boolean(el && s && !s.isCollapsed && s.rangeCount && s.getRangeAt(0).intersectsNode(el));
}
document.addEventListener('selectionchange', () => {
  if (!getSelection()?.isCollapsed) return;
  if (listWaits && !mouseDown) drawList();
  if (heldBack.size) { heldBack.forEach(drawSoon); heldBack.clear(); }
});

/** Replacing a button or a row while the mouse is down on it would lose the click, so the list waits. */
let mouseDown = false;
let listWaits = false;
document.addEventListener('pointerdown', () => { mouseDown = true; }, true);
for (const end of ['pointerup', 'pointercancel']) {
  document.addEventListener(end, () => setTimeout(() => {
    mouseDown = false;
    if (listWaits) drawList();
  }), true);
}

function drawList(): void {
  listWaits = Boolean(listView?.body.childElementCount) && (mouseDown || selectedIn(listView?.root));
  if (!listView || listWaits) return;
  const all = sorted();
  if (!cursor || !exists(cursor)) cursor = selectedId() ?? all[0]?.id ?? null;
  const open = new Set(layout.panes.map((p) => p.chatId));
  const scroll = listView.body.scrollTop;
  if (all.length) {
    listView.body.replaceChildren(h('div', { class: 'rows', role: 'listbox', 'aria-label': 'Chats' },
      h('div', { class: 'head', role: 'presentation' }, h('span', {}, 'Name'), h('span', {}, 'Model'), h('span', {}, 'State'), h('span', {}, 'Cost')),
      ...all.map((c) => h('div', {
        class: `row ${c.state}${open.has(c.id) ? ' open' : ''}`, role: 'option', 'aria-selected': String(c.id === cursor), 'data-chat': c.id, title: c.title,
        onclick: () => { if (getSelection()?.isCollapsed) clickRow(c.id); },
      }, h('span', { class: 'cut' }, c.title), h('span', { class: 'cut' }, c.model), h('span', { class: 'cut state' }, c.stateLabel), h('span', { class: 'cut' }, c.cost)))));
  } else {
    listView.body.replaceChildren(h('div', { class: 'empty' }, h('p', {}, 'No chats yet.'), h('p', {}, 'Write in the command line below and press Enter, or press F7.')));
  }
  listView.body.scrollTop = scroll;
  listView.path.textContent = `${chats.size === 1 ? '1 chat' : `${chats.size} chats`}${terminals.size ? `, ${terminals.size} Claude Code` : ''}`;
  const writing = all.filter((c) => c.state === 'writing').length;
  const { foot } = listView;
  keepFocus(foot, () => foot.replaceChildren(
    h('span', { class: 'cut' }, writing ? `${writing} writing` : 'All quiet'),
    button(cursor && terminals.has(cursor) ? 'Close' : 'Delete', () => act('delete'), { disabled: !cursor })));
}

function drawPane(i: number): void {
  const v = views[i];
  if (!v) return;
  const terminal = terminalIn(i);
  if (terminal) return drawTerminal(v, i, terminal);
  const chat = chatIn(i);
  const name = chat?.title ?? 'No chat';
  v.title.textContent = name;
  v.root.setAttribute('aria-label', name);
  v.path.textContent = chat ? [chat.modelLabel, accounts.get(chat.vendor)?.via].filter(Boolean).join(', ') : 'Nothing open';
  const status = chat ? `${STATES[chat.state]}, ${chatCost(chat)}` : '';
  if (v.foot.dataset.status !== status) {
    v.foot.dataset.status = status;
    v.foot.replaceChildren(h('span', { class: 'cut' }, status), ...(chat?.state === 'writing' ? [button('Stop', () => { choosePanel(i); act('stop'); })] : []));
  }

  const list = chat ? messages.get(chat.id) : undefined;
  if (chat && !list) { load(chat.id); return; }
  if (!list?.length) {
    v.shown.clear();
    v.log.replaceChildren(...welcome(chat));
    return;
  }
  const atEnd = v.body.scrollHeight - v.body.scrollTop - v.body.clientHeight < 40;
  if (!v.shown.size) v.log.replaceChildren();
  for (const m of list) {
    const old = v.shown.get(m.id);
    if (old && drawnAs.get(old) === lookOf(m)) continue;
    if (old && selectedIn(old)) { heldBack.add(m); continue; }
    const el = drawMessage(m);
    v.shown.set(m.id, el);
    if (old) old.replaceWith(el);
    else v.log.append(el);
  }
  if (atEnd) v.body.scrollTop = v.body.scrollHeight;
}

function drawTerminal(v: PaneView, i: number, t: TerminalInfo): void {
  v.title.textContent = t.name;
  v.root.setAttribute('aria-label', `Claude Code, ${t.name}`);
  v.path.textContent = `Claude Code, ${t.folder}`;
  if (!v.body.classList.contains('screen')) {
    v.body.classList.add('screen');
    v.body.replaceChildren(screenFor(t.id, { info: (id) => terminals.get(id), isAppKey, problem }));
  }
  const again = (label: string, continueLast: boolean): HTMLButtonElement =>
    button(label, () => { choosePanel(i); run(call('startTerminal', { id: t.id, continueLast })); });
  v.foot.replaceChildren(
    h('span', { class: 'cut' }, { running: 'Claude Code handles sign-in and billing', ended: 'ended', missing: 'Not installed', installing: 'Installing Claude Code' }[t.state]),
    ...(t.state === 'ended' ? [h('span', {}, again('Continue', true), ' ', again('Start', false))] : []),
    ...(t.state === 'missing' ? [h('span', {}, button('Install page', () => void bridge.open(INSTALL_PAGE)), ' ', again('Look again', false), ' ', button('Install Claude Code', () => { choosePanel(i); run(call('installClaude', { id: t.id })); }, { class: 'btn main' }))] : []));
}

function welcome(chat: ChatSummary | null): Node[] {
  const ready = [...accounts.values()].some((a) => a.state === 'ok');
  return [h('div', { class: 'empty' },
    h('p', {}, chat ? 'This chat is empty. Write in the command line below and press Enter.' : 'Open a chat from the list, or write in the command line below to start one.'),
    !ready && h('p', {}, 'No vendor is connected yet. Add an API key or sign in first.'),
    !ready && button('Open Settings (F9)', () => act('settings')))];
}

/** What a message looked like when it was drawn, so an unchanged one is left alone. */
const drawnAs = new WeakMap<HTMLElement, string>();
const lookOf = (m: Message): string => JSON.stringify([m.state, m.text.length, m.note, m.usage, m.costUsd, m.billing, m.modelLabel]);

function drawMessage(m: Message): HTMLElement {
  const writing = m.state === 'writing';
  const body = h('div', { class: `text${writing ? ' writing' : ''}` });
  if (m.role === 'user') body.textContent = m.text;
  else body.append(...markdown(m.text));
  const el = h('article', { class: `msg ${m.role} ${m.state}`, 'data-message': m.id },
    h('header', {}, h('b', { class: 'cut' }, m.role === 'user' ? 'You' : m.modelLabel), h('span', {}, m.role === 'user' ? '' : messageCost(m))),
    body,
    m.note && h('div', { class: 'note' }, m.note));
  drawnAs.set(el, lookOf(m));
  return el;
}

/** Redraws one message in every panel that shows it. Many small pieces of text share one redraw. */
const dirty = new Set<Message>();
/** Messages that changed while text in them was selected. */
const heldBack = new Set<Message>();
function drawSoon(m: Message): void {
  if (!dirty.size) {
    requestAnimationFrame(() => {
      for (const d of dirty) {
        for (const v of views) {
          const old = v.shown.get(d.id);
          if (!old) continue;
          if (selectedIn(old)) { heldBack.add(d); continue; }
          const atEnd = v.body.scrollHeight - v.body.scrollTop - v.body.clientHeight < 40;
          const el = drawMessage(d);
          v.shown.set(d.id, el);
          old.replaceWith(el);
          if (atEnd) v.body.scrollTop = v.body.scrollHeight;
        }
      }
      dirty.clear();
    });
  }
  dirty.add(m);
}

function drawCommand(): void {
  const chat = selectedChat();
  const terminal = terminalIn(selected);
  const where = views.length > 1 ? `${selected + 1}: ` : '';
  byId('prompt').textContent = `${where}${terminal?.name ?? chat?.title ?? 'New chat'} >`;
  text.readOnly = Boolean(terminal);
  text.placeholder = terminal ? 'Type in the Claude Code panel. Control Tab goes to the next panel' : chat && !chat.model ? 'Choose a model with F2, then write' : 'Write a message';
  const account = chat ? accounts.get(chat.vendor) : undefined;
  const plan = byId('plan');
  plan.hidden = !account?.usageUrl;
  if (account?.usageUrl) plan.replaceChildren(`Using ${account.via} `, button('Manage usage', () => void bridge.open(account.usageUrl!), { class: 'link' }));
  document.title = terminal ? `${terminal.name} - Polymander` : chat ? `${chat.title} - Polymander` : 'Polymander';
}

function drawKeys(): void {
  const keys: [string, string, string][] = [
    ['F1', 'Help', 'help'], ['F2', 'Model', 'model'], ['F3', 'Beside', 'beside'], ['F4', 'Claude Code', 'code'], ['F7', 'New', 'new'], ['F9', 'Settings', 'settings'], ['F10', 'List', 'list'],
  ];
  byId('keys').replaceChildren(...keys.map(([key, label, action]) => h('button', { type: 'button', onclick: () => act(action) }, h('b', {}, key), label)));
}

// Layout

/** The visible panels from left to right with their shares, which add up to 100. */
function shares(): number[] {
  const total = layout.panes.reduce((n, p) => n + p.size, 0);
  const room = layout.listHidden ? 100 : 100 - layout.listWidth;
  const panes = layout.panes.map((p) => (p.size / total) * room);
  return layout.listHidden ? panes : [layout.listWidth, ...panes];
}

const panels = (): HTMLElement[] => [...work.querySelectorAll<HTMLElement>('.panel')];

function sizePanels(): void {
  const all = shares();
  panels().forEach((p, i) => { p.style.flex = `${all[i]} 1 0`; });
  work.querySelectorAll('.divider').forEach((d, i) => d.setAttribute('aria-valuenow', String(Math.round(all.slice(0, i + 1).reduce((a, b) => a + b, 0)))));
}

/** Moves a divider by a share of the space. Only the two panels beside it change. */
function moveDivider(i: number, by: number): void {
  const all = shares();
  const left = all[i];
  const right = all[i + 1];
  if (left === undefined || right === undefined) return;
  const wide = panels().reduce((n, p) => n + p.offsetWidth, 0) || 1;
  const least = Math.min((NARROWEST / wide) * 100, (left + right) / 2);
  const to = Math.max(least, Math.min(left + right - least, left + by));
  all[i] = to;
  all[i + 1] = left + right - to;
  if (!layout.listHidden) layout.listWidth = all.shift()!;
  layout.panes.forEach((p, n) => { p.size = all[n]!; });
  sizePanels();
  saveLayout();
}

function divider(i: number): HTMLElement {
  const el = h('div', { class: 'divider', role: 'separator', tabIndex: 0, 'aria-orientation': 'vertical', 'aria-label': 'Divider between panels', 'aria-valuemin': '0', 'aria-valuemax': '100' });
  el.onpointerdown = (e) => {
    e.preventDefault();
    el.focus();
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('dragging');
    let x = e.clientX;
    const wide = panels().reduce((n, p) => n + p.offsetWidth, 0) || 1;
    el.onpointermove = (m) => {
      const before = el.getBoundingClientRect().left;
      moveDivider(i, ((m.clientX - x) / wide) * 100);
      // Follow the real movement, so the divider stays under the pointer after it reached a limit.
      x += el.getBoundingClientRect().left - before;
    };
    el.onlostpointercapture = () => {
      el.onpointermove = el.onlostpointercapture = null;
      document.body.classList.remove('dragging');
      focusHome();
    };
  };
  el.onkeydown = (e) => {
    const by = { ArrowLeft: -2, ArrowRight: 2 }[e.key];
    if (!by || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    moveDivider(i, by);
  };
  return el;
}

/** Moves the divider at the right side of the active panel, or at the left side of the last one. */
function nudge(by: number): void {
  const at = inList && !layout.listHidden ? 0 : selected + (layout.listHidden ? 0 : 1);
  const last = panels().length - 2;
  if (last >= 0) moveDivider(Math.min(at, last), by);
}

let saveTimer = 0;
function saveLayout(): void {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(saveNow, 200);
}
function saveNow(): void {
  clearTimeout(saveTimer);
  saveTimer = 0;
  run(call('setSettings', { layout }));
}
window.addEventListener('pagehide', () => { if (saveTimer) saveNow(); });

// Panels and chats

function keepDraft(): void { drafts.set(layout.panes[selected]?.chatId ?? null, text.value); }
function useDraft(): void {
  text.value = drafts.get(layout.panes[selected]?.chatId ?? null) ?? '';
  fitText();
}

function choosePanel(which: 'list' | number): void {
  if (which === 'list') inList = true;
  else {
    inList = false;
    if (which !== selected) {
      keepDraft();
      selected = which;
      useDraft();
    }
    cursor = selectedId() ?? cursor;
  }
  drawSelection();
  drawList();
  drawCommand();
  focusHome();
}

/** A click opens the chat and leaves the arrow keys in the list. What is typed goes to that chat either way. */
function clickRow(id: string): void {
  cursor = id;
  openChat(id);
  if (terminals.has(id) || layout.listHidden) return;
  choosePanel('list');
}

/** Goes to the panel on the left or right, and stops at the last one. */
function sidePanel(step: number): void {
  const stops: ('list' | number)[] = [...(layout.listHidden ? [] : ['list' as const]), ...layout.panes.keys()];
  const to = stops[stops.indexOf(inList && !layout.listHidden ? 'list' : selected) + step];
  if (to !== undefined) choosePanel(to);
}

function nextPanel(step: number): void {
  const stops: ('list' | number)[] = [...(layout.listHidden ? [] : ['list' as const]), ...layout.panes.keys()];
  const now = stops.indexOf(inList && !layout.listHidden ? 'list' : selected);
  choosePanel(stops[(now + step + stops.length) % stops.length]!);
}

/** Opens a chat in the selected panel, or goes to the panel that already shows it. */
function openChat(id: string): void {
  const there = layout.panes.findIndex((p) => p.chatId === id);
  if (there >= 0) return choosePanel(there);
  keepDraft();
  layout.panes[selected]!.chatId = id;
  layoutChanged();
}

function openBeside(id: string | null): void {
  const there = id ? layout.panes.findIndex((p) => p.chatId === id) : -1;
  if (there >= 0) return choosePanel(there);
  keepDraft();
  // The new panel gets an average share, and the others give up space in proportion.
  const size = layout.panes.reduce((n, p) => n + p.size, 0) / layout.panes.length;
  layout.panes.splice(selected + 1, 0, { chatId: id, size });
  selected++;
  layoutChanged();
}

/** Takes a panel away. The chat and its reply go on in the hub. */
function hidePane(i: number): void {
  if (layout.panes.length < 2) return;
  keepDraft();
  layout.panes.splice(i, 1);
  if (selected > i || selected >= layout.panes.length) selected--;
  layoutChanged();
}

function layoutChanged(): void {
  inList = false;
  cursor = selectedId() ?? cursor;
  useDraft();
  drawAll();
  saveLayout();
  focusHome();
}

const loading = new Set<string>();
function load(id: string): void {
  if (loading.has(id)) return;
  loading.add(id);
  run(call('getChat', { chatId: id }).then((r) => {
    messages.set(id, r.messages);
    showChat(id, true);
  }).finally(() => loading.delete(id)));
}

function showChat(id: string, toEnd = false): void {
  layout.panes.forEach((p, i) => {
    if (p.chatId !== id) return;
    drawPane(i);
    const body = views[i]?.body;
    if (toEnd && body) body.scrollTop = body.scrollHeight;
  });
}

async function newChat(model?: ModelRef): Promise<ChatSummary> {
  const chat = await call('createChat', model ? { model } : {});
  chats.set(chat.id, chat);
  messages.set(chat.id, []);
  return chat;
}

function pickModel(then?: () => void): void {
  if (terminalIn(selected)) return notice('Claude Code chooses its model itself. Type /model in its panel.');
  const chat = selectedChat();
  const pane = layout.panes[selected]!;
  void chooseModel({
    title: chat ? `Model for "${chat.title}"` : 'Model for a new chat',
    accounts: [...accounts.values()],
    current: chat?.model ? { vendor: chat.vendor, model: chat.model, label: chat.modelLabel } : settings.defaultModel,
    openSettings,
    openLocal: () => openLocal(),
    onPick: (model) => run((async () => {
      // The first model anyone picks is also a sensible one for new chats.
      if (!settings.defaultModel) await call('setSettings', { defaultModel: model });
      if (chat) chats.set(chat.id, await call('setChatModel', { chatId: chat.id, model }));
      else {
        const made = await newChat(model);
        pane.chatId = made.id;
        drafts.set(made.id, text.value);
        layoutChanged();
      }
      then?.();
    })()),
  });
}

let sending = false;
async function send(): Promise<void> {
  const words = text.value.trim();
  if (!words || sending || terminalIn(selected)) return;
  const chat = selectedChat();
  if (!(chat ? chat.model : settings.defaultModel)) return pickModel(() => run(send()));
  sending = true;
  try {
    let id = chat?.id;
    if (!id) {
      const pane = layout.panes[selected]!;
      id = (await newChat()).id;
      pane.chatId = id;
      drafts.set(id, text.value);
      layoutChanged();
    }
    await call('send', { chatId: id, text: words });
    drafts.delete(id);
    drafts.delete(null);
    if (selectedChat()?.id === id) { text.value = ''; fitText(); }
    notice('');
    const at = layout.panes.findIndex((p) => p.chatId === id);
    const body = views[at]?.body;
    if (body) body.scrollTop = body.scrollHeight;
  } finally {
    sending = false;
  }
}

function fitText(): void {
  text.style.height = 'auto';
  text.style.height = `${text.scrollHeight}px`;
}

// Actions, shared by keys, buttons and the menu

const openSettings = (): void => showSettings({ accounts: () => [...accounts.values()], settings: () => settings, openLocal });

const openLocal = (goBack?: () => void): void => showLocalModels({
  ...(goBack && { goBack }),
  onUse: (m) => run((async () => {
    const model = { vendor: 'ollama', model: m.name, label: m.name };
    if (!settings.defaultModel) await call('setSettings', { defaultModel: model });
    openChat((await newChat(model)).id);
  })()),
});

const problem = (e: unknown): void => notice(e instanceof Error ? e.message : String(e));

/** Opens Claude Code in an empty selected panel, or beside the current one. */
async function openCode(folder: string): Promise<void> {
  const terminal = await call('openTerminal', { folder });
  terminals.set(terminal.id, terminal);
  if (selectedId()) openBeside(terminal.id);
  else openChat(terminal.id);
}

function act(action: string): void {
  if (dialogOpen()) return;
  notice('');
  const chat = selectedChat();
  switch (action) {
    case 'help': return showHelp();
    case 'settings': return openSettings();
    case 'local': return openLocal();
    case 'model': return pickModel();
    case 'new': return run(newChat().then((c) => openChat(c.id)));
    case 'beside': {
      if (layout.panes.length >= MOST_PANES) return notice('No more panels fit. Hide one first.');
      const open = new Set(layout.panes.map((p) => p.chatId));
      const others = sorted().filter((c) => !open.has(c.id)).map((c) => ({ group: '', label: c.title, note: c.model, value: c.id as string | null }));
      return chooseChat([{ group: '', label: 'New chat', note: '', value: null }, ...others], (id) => {
        if (id) openBeside(id);
        else run(newChat().then((c) => openBeside(c.id)));
      });
    }
    case 'code': {
      if (layout.panes.length >= MOST_PANES && selectedId()) return notice('No more panels fit. Hide one first.');
      const recent = [...new Set([...terminals.values()].sort((a, b) => b.updatedAt - a.updatedAt).map((t) => t.folder))];
      return chooseFolder(projects, recent.filter((f) => f !== projects), (known) => run((async () => {
        const folder = known ?? await bridge.pickFolder();
        if (folder) await openCode(folder);
        else focusHome();
      })()));
    }
    case 'list':
      layout.listHidden = !layout.listHidden;
      if (layout.listHidden) inList = false;
      drawAll();
      focusHome();
      return saveLayout();
    case 'stop': return chat?.state === 'writing' ? run(call('stop', { chatId: chat.id })) : undefined;
    case 'hidePane': return layout.panes.length > 1 ? hidePane(selected) : window.close();
    case 'delete': {
      const id = inList || !selectedId() ? cursor : selectedId();
      const terminal = terminals.get(id ?? '');
      if (terminal) return confirmClose(terminal.name, () => run(call('closeTerminal', { id: terminal.id })));
      const target = inList && cursor ? chats.get(cursor) : chat ?? chats.get(cursor ?? '');
      return target ? confirmDelete(target.title, () => run(call('deleteChat', { chatId: target.id }))) : undefined;
    }
    case 'selectChat': return selectChat();
    case 'narrower': return nudge(-2);
    case 'wider': return nudge(2);
  }
}

const PLAIN_KEYS: Record<string, string> = { F1: 'help', F2: 'model', F3: 'beside', F4: 'code', F7: 'new', F9: 'settings', F10: 'list', Escape: 'stop' };
const COMMAND_KEYS: Record<string, string> = {
  1: 'help', 2: 'model', 3: 'beside', 4: 'code', 7: 'new', 9: 'settings', 0: 'list', n: 'new', ',': 'settings', '.': 'stop', w: 'hidePane',
};

/** From a button or a panel to the nearest button or panel. */
function goTo(from: Element, to: Direction): boolean {
  const next = nextStop(document.body, from, to);
  if (!next) return false;
  const panel = next.dataset.stop;
  if (panel === undefined) next.focus();
  else choosePanel(panel === 'list' ? 'list' : Number(panel));
  return true;
}

function moveInList(e: KeyboardEvent): boolean {
  const all = sorted();
  const at = all.findIndex((c) => c.id === cursor);
  // One more press at the end goes on to the buttons. Holding the key down stops at the end.
  if (listView && isArrow(e.key) && (e.key === 'ArrowUp' ? at <= 0 : at === all.length - 1)) return e.repeat || goTo(listView.body, e.key);
  const to = { ArrowUp: at - 1, ArrowDown: at + 1, PageUp: at - 10, PageDown: at + 10, Home: 0, End: all.length - 1 }[e.key];
  if (to !== undefined) {
    cursor = all[Math.max(0, Math.min(all.length - 1, to))]?.id ?? null;
    drawList();
    listView?.body.querySelector('[aria-selected=true] span')?.scrollIntoView({ block: 'nearest' });
    return true;
  }
  if (e.key === 'Enter' && cursor) { openChat(cursor); return true; }
  return false;
}

function scrollChat(e: KeyboardEvent): boolean {
  const body = views[selected]?.body;
  const page = (body?.clientHeight ?? 0) * 0.9;
  const by = { ArrowUp: -48, ArrowDown: 48, PageUp: -page, PageDown: page, Home: -1e9, End: 1e9 }[e.key];
  if (by === undefined || !body) return false;
  const before = body.scrollTop;
  body.scrollBy({ top: by });
  if (isArrow(e.key) && body.scrollTop === before && !e.repeat) {
    const inside = e.key === 'ArrowDown' ? body.querySelector<HTMLElement>('.empty button') : null;
    if (!inside) return goTo(body, e.key);
    inside.focus();
  }
  return true;
}

function selectChat(): void {
  const log = views[selected]?.log;
  if (log?.isConnected) getSelection()?.selectAllChildren(log);
}

const inTerminal = (): boolean => Boolean(document.activeElement?.closest('.terminal'));

/**
 * In a terminal, every key goes to Claude Code except the function keys, the Command shortcuts and Control Tab.
 * Without a Command key, the Control shortcuts go to Claude Code too, because it uses many of them itself.
 */
function isAppKey(e: KeyboardEvent): boolean {
  if (onMac() && e.metaKey) return true;
  if (isDividerKey(e)) return true;
  return (e.ctrlKey && e.key === 'Tab') || (e.key !== 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key in PLAIN_KEYS);
}

/** Linux desktops use Control Alt with the arrows to change the workspace, so it is Alt Shift there. */
const isDividerKey = (e: KeyboardEvent): boolean =>
  (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.altKey && (onMac() ? e.metaKey : e.shiftKey && !e.ctrlKey);

function onKey(e: KeyboardEvent): boolean {
  if (e.isComposing) return false;
  if (e.ctrlKey && e.key === 'Tab') { nextPanel(e.shiftKey ? -1 : 1); return true; }
  if (inTerminal() && (!isAppKey(e) || (e.metaKey && ['Backspace', '.'].includes(e.key)))) return false;
  if (isDividerKey(e)) { act(e.key === 'ArrowLeft' ? 'narrower' : 'wider'); return true; }
  if (isShortcut(e)) {
    if (e.key === 'Backspace' && !text.value) { act('delete'); return true; }
    if (e.key.toLowerCase() === 'a' && !e.shiftKey && !e.altKey && !text.value && !inTerminal()) { selectChat(); return true; }
    const action = !e.altKey && !e.shiftKey && !(e.metaKey && e.ctrlKey) ? COMMAND_KEYS[e.key.toLowerCase()] : undefined;
    if (action) act(action);
    return Boolean(action);
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return false;
  const onButton = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
  if (onButton && e.key === 'Escape') { focusHome(); return true; }
  const action = PLAIN_KEYS[e.key];
  if (action) { act(action); return true; }
  if (onButton && isArrow(e.key) && !e.shiftKey) { goTo(onButton, e.key); return true; }
  if (e.key === 'Tab') { nextPanel(e.shiftKey ? -1 : 1); return true; }
  // A button that has the focus keeps its own Enter and Space.
  if (onButton && ['Enter', ' '].includes(e.key)) return false;
  if (document.activeElement !== text && (e.key.length === 1 || e.key === 'Enter')) text.focus();
  if (!text.value && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && document.activeElement?.getAttribute('role') !== 'separator') {
    sidePanel(e.key === 'ArrowLeft' ? -1 : 1);
    return true;
  }
  if (!text.value && !e.shiftKey && (inList ? moveInList(e) : scrollChat(e))) return true;
  if (e.key === 'Enter' && !e.shiftKey) { run(send()); return true; }
  return false;
}

/** Takes away the panels of a chat or terminal that no longer exists. */
function removePanes(id: string): void {
  const was = selectedId() === id;
  drafts.delete(id);
  const before = layout.panes.slice(0, selected).filter((p) => p.chatId === id).length;
  layout.panes = layout.panes.filter((p) => p.chatId !== id);
  if (!layout.panes.length) layout.panes = [{ chatId: null, size: 1 }];
  selected = Math.max(0, Math.min(selected - before, layout.panes.length - 1));
  if (was) useDraft();
  drawAll();
  saveLayout();
  if (!dialogOpen()) focusHome();
}

// Events from the hub

function onEvent({ event, data }: HubEvent): void {
  switch (event) {
    case 'chat':
      chats.set(data.id, data);
      drawList();
      showChat(data.id);
      return drawCommand();
    case 'chatDeleted':
      chats.delete(data.chatId);
      messages.delete(data.chatId);
      return removePanes(data.chatId);
    case 'terminal':
      terminals.set(data.id, data);
      drawList();
      return showChat(data.id);
    case 'local': return localChanged(data);
    case 'terminalOutput': return terminalOutput(data.id, data.at, data.data);
    case 'terminalClosed':
      terminals.delete(data.id);
      forgetTerminal(data.id);
      return removePanes(data.id);
    case 'message': {
      const list = messages.get(data.chatId);
      if (!list) return;
      const known = list.find((m) => m.id === data.id);
      // Changed in place, because a redraw that is already planned holds on to this object.
      if (known) Object.assign(known, data);
      else list.push(data);
      return showChat(data.chatId);
    }
    case 'delta': {
      const m = messages.get(data.chatId)?.find((x) => x.id === data.messageId);
      if (!m) return;
      m.text = m.text.slice(0, data.at) + data.text;
      return drawSoon(m);
    }
    case 'account':
      accounts.set(data.vendor, data);
      accountChanged(data);
      layout.panes.forEach((p, i) => { if (!p.chatId || !messages.get(p.chatId)?.length) drawPane(i); });
      return drawCommand();
    case 'signedIn': {
      const account = accounts.get(data.vendor);
      if (data.first && account) { closeDialog(); planNotice(account); }
      return;
    }
    case 'settings':
      settings = data;
      applyTheme(settings.theme);
      return recolourTerminals();
  }
}

async function start(again = false): Promise<void> {
  const state = await call('getState', {});
  projects = state.projects;
  accounts.clear();
  chats.clear();
  messages.clear();
  terminals.clear();
  forgetTerminals();
  for (const a of state.accounts) accounts.set(a.vendor, a);
  for (const c of state.chats) chats.set(c.id, c);
  for (const t of state.terminals) terminals.set(t.id, t);
  settings = state.settings;
  applyTheme(settings.theme);
  // After the hub was away, the layout on the screen is newer than the saved one.
  if (again) saveLayout();
  else if (settings.layout?.panes.length) layout = settings.layout;
  for (const p of layout.panes) if (p.chatId && !exists(p.chatId)) p.chatId = null;
  selected = Math.min(selected, layout.panes.length - 1);
  if (layout.listHidden) inList = false;
  drawAll();
  if (!dialogOpen()) focusHome();
}

bridge.onEvent(onEvent);
bridge.onAction(act);
bridge.onHub(() => {
  notice('The hub stopped. Starting it again.');
  run(start(true).then(() => notice('')));
});

// A key that a dialog has used is marked as handled, and must not reach the command line as well.
document.addEventListener('keydown', (e) => { if (!e.defaultPrevented && !dialogOpen() && onKey(e)) e.preventDefault(); });
document.addEventListener('click', (e) => {
  // Keep the keyboard in the command line, unless the user is selecting text to copy.
  if (dialogOpen() || (e.target as Element).closest('.divider, .terminal, [aria-haspopup], [popover]') || !getSelection()?.isCollapsed) return;
  focusHome();
});
text.addEventListener('input', fitText);
byId('command').addEventListener('submit', (e) => { e.preventDefault(); run(send()); });

setHome(focusHome);
applyTheme(settings.theme);
drawKeys();
text.focus();
run(start());
