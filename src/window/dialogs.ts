// Every dialog uses the one <dialog> element, which keeps the keyboard inside it while it is open.
import type { Account, ModelRef, Settings } from '../shared/types.ts';
import { arrowInDialog } from './arrows.ts';
import { button, byId, h } from './dom.ts';
import { bridge, call } from './hub.ts';
import { keyNames, onMac } from './platform.ts';
import { themeButton } from './theme-menu.ts';
import { THEMES } from './themes.ts';

const dialog = byId('dialog') as HTMLDialogElement;
let back: (() => void) | null = null;
let onAccount: ((a: Account) => void) | null = null;

export const dialogOpen = (): boolean => dialog.open;
export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Runs when this dialog is closed or replaced by another one. Returns a function that ends it earlier. */
let ends: (() => void)[] = [];
export function onDialogEnd(fn: () => void): () => void {
  ends.push(fn);
  return () => { back = null; closeDialog(); };
}
function end(): void {
  onAccount = null;
  for (const fn of ends.splice(0)) fn();
}

/** `goBack` runs instead of closing, for a dialog that was opened from another one. */
export function show(title: string, content: (Node | string)[], focus?: HTMLElement, goBack: (() => void) | null = null): void {
  end();
  back = goBack;
  dialog.replaceChildren(h('h2', { id: 'dialog-title' }, title), ...content);
  if (!dialog.open) dialog.showModal();
  (focus ?? dialog.querySelector<HTMLElement>('.main, button'))?.focus();
}

export function closeDialog(): void {
  if (back) return back();
  dialog.close();
  goHome();
}

let home = (): void => byId('text').focus();
/** Sets where the keyboard goes when no dialog is open. */
export function setHome(fn: () => void): void { home = fn; }

/**
 * The browser gives the focus back while the page behind the dialog is still switched off. The command line
 * then has the focus but takes no text. Reading the layout switches the page on, and a new focus works.
 */
function goHome(): void {
  (document.activeElement as HTMLElement | null)?.blur();
  void document.body.offsetHeight;
  home();
}

dialog.addEventListener('cancel', (e) => { e.preventDefault(); closeDialog(); });
// Only a press that starts outside closes the dialog, so dragging over text and letting go outside does not.
let outside = false;
dialog.addEventListener('pointerdown', (e) => { outside = e.target === dialog && isOutside(e); });
dialog.addEventListener('click', (e) => { if (outside && e.target === dialog) closeDialog(); });
function isOutside(e: MouseEvent): boolean {
  const r = dialog.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}
dialog.addEventListener('keydown', (e) => { if (!e.defaultPrevented && arrowInDialog(dialog, e)) e.preventDefault(); });
dialog.addEventListener('close', () => {
  // This event comes a moment late, and another dialog can be open by then.
  if (dialog.open) return;
  back = null;
  end();
  dialog.replaceChildren();
  goHome();
});

// Choosing from a list

export interface Choice<T> { group: string; label: string; note: string; value: T }
const MOST_SHOWN = 200;

function chooser<T>(o: { title: string; hint: string; choices: Choice<T>[]; current?: (v: T) => boolean; empty: string; onPick: (v: T) => void; extra?: Node[]; footer?: Node[]; goBack?: () => void }): void {
  let shown: Choice<T>[] = [];
  let at = 0;
  const filter = h('input', { type: 'text', placeholder: o.hint, 'aria-label': o.hint, role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'choices', spellcheck: false });
  const list = h('div', { class: 'choices', id: 'choices', role: 'listbox', 'aria-label': o.title });

  const pick = (c: Choice<T> | undefined): void => {
    if (!c) return;
    closeDialog();
    o.onPick(c.value);
  };
  const mark = (to: number): void => {
    at = Math.max(0, Math.min(shown.length - 1, to));
    list.querySelectorAll('.choice').forEach((el, i) => {
      el.setAttribute('aria-selected', String(i === at));
      if (i === at) el.scrollIntoView({ block: 'nearest' });
    });
    filter.setAttribute('aria-activedescendant', `choice-${at}`);
  };
  const draw = (): void => {
    const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = o.choices.filter((c) => { const t = `${c.group} ${c.label} ${c.note}`.toLowerCase(); return words.every((w) => t.includes(w)); });
    shown = found.slice(0, MOST_SHOWN);
    const rows: Node[] = [];
    shown.forEach((c, i) => {
      if (c.group && c.group !== shown[i - 1]?.group) rows.push(h('div', { class: 'group', role: 'presentation' }, c.group));
      rows.push(h('div', { class: 'choice', role: 'option', id: `choice-${i}`, onclick: () => pick(c) }, h('span', { class: 'cut' }, c.label), h('span', {}, c.note)));
    });
    if (!shown.length) rows.push(h('p', { class: 'empty' }, o.choices.length ? 'Nothing matches.' : o.empty));
    if (found.length > shown.length) rows.push(h('p', { class: 'empty' }, `${found.length - shown.length} more. Type a part of the name to find them.`));
    list.replaceChildren(...rows);
    const now = words.length ? -1 : shown.findIndex((c) => o.current?.(c.value));
    mark(Math.max(0, now));
  };
  filter.oninput = draw;
  filter.onkeydown = (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[e.key];
    // Past the last line, the next Down goes on to the buttons.
    if (e.key === 'ArrowDown' && !e.repeat && at >= shown.length - 1) return;
    if (step) { e.preventDefault(); mark(at + step); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(shown[at]); }
  };
  show(o.title, [filter, list, ...(o.extra ?? []), h('div', { class: 'buttons' }, ...(o.footer ?? []), button('Cancel', closeDialog))], filter, o.goBack ?? null);
  draw();
}

export function chooseChat(chats: Choice<string | null>[], onPick: (chatId: string | null) => void): void {
  chooser({ title: 'Open a chat beside this one', hint: 'Find a chat', choices: chats, empty: 'There is no other chat.', onPick });
}

/** The projects folder comes first and is selected, so Enter is enough. */
export function chooseFolder(projects: string, recent: string[], onPick: (folder: string | null) => void): void {
  chooser<string | null>({
    title: 'Open Claude Code in a folder', hint: 'Find a folder', empty: '', onPick,
    choices: [
      { group: '', label: 'Projects', note: projects, value: projects },
      ...recent.map((f) => ({ group: '', label: f.split('/').at(-1) || f, note: f, value: f })),
      { group: '', label: 'Another folder...', note: '', value: null },
    ],
    extra: [h('p', {}, 'This runs the Claude Code that is installed on this computer. If it is not installed yet, the panel offers to install it. You sign in inside Claude Code itself, with your Claude plan or a key. Polymander does not see or keep that sign-in.')],
  });
}

export function confirmClose(name: string, onYes: () => void): void {
  show('Close this Claude Code panel?', [
    h('p', {}, `Claude Code in "${name}" stops, also when it is in the middle of something. Your files stay as they are.`),
    h('div', { class: 'buttons' }, button('Cancel', closeDialog), button('Close it', () => { closeDialog(); onYes(); }, { class: 'btn main' })),
  ]);
}

export async function chooseModel(o: { title: string; accounts: Account[]; current: ModelRef | null; onPick: (m: ModelRef) => void; openSettings: () => void; openLocal: () => void; goBack?: () => void }, refresh = false): Promise<void> {
  show(o.title, [h('p', {}, 'Asking the vendors for their models...'), h('div', { class: 'buttons' }, button('Cancel', closeDialog))], undefined, o.goBack ?? null);
  const waiting = dialog.firstChild;
  const { models, problems } = await call('listModels', { refresh }).catch((e: unknown) => ({ models: [], problems: [{ vendor: '', label: '', message: messageOf(e) }] }));
  // The user may have closed the dialog or opened another one in the meantime.
  if (!dialog.open || dialog.firstChild !== waiting) return;
  const via = new Map(o.accounts.map((a) => [a.vendor, a.via]));
  chooser<ModelRef>({
    title: o.title,
    hint: 'Find a model',
    choices: models.map((m) => ({ group: via.get(m.vendor) ?? m.vendor, label: m.label, note: m.note ?? '', value: { vendor: m.vendor, model: m.id, label: m.label } })),
    current: (m) => m.vendor === o.current?.vendor && m.model === o.current.model,
    empty: 'No models yet. Add an account in Settings first.',
    extra: problems.map((p) => h('p', { class: 'bad' }, p.message)),
    footer: [button('Refresh', () => void chooseModel(o, true)), button('Models on this computer', o.openLocal), button('Settings', o.openSettings)],
    onPick: o.onPick,
    ...(o.goBack && { goBack: o.goBack }),
  });
}

// Settings

const STATES: Record<Account['state'], string> = { unset: 'Not set up', checking: 'Checking', ok: 'Connected', error: 'Problem' };

export function showSettings(o: { accounts: () => Account[]; settings: () => Settings; openLocal: (goBack: () => void) => void }): void {
  const again = (): void => showSettings(o);
  const problem = h('p', { class: 'bad', role: 'alert' });
  const run = (job: Promise<unknown>): void => {
    problem.textContent = '';
    job.catch((e: unknown) => { problem.textContent = messageOf(e); });
  };
  const inputs = new Map<string, HTMLInputElement>();
  const rows = new Map<string, HTMLElement>();

  const row = (a: Account): HTMLElement => {
    const check = button('Check', () => run(call('checkAccount', { vendor: a.vendor })));
    const help = a.helpUrl && button(a.auth === 'key' ? 'Get a key' : a.auth === 'none' ? 'Get it' : 'About', () => void bridge.open(a.helpUrl!));
    const remove = (label: string): HTMLButtonElement => button(label, () => run(call('removeAccount', { vendor: a.vendor }).then((r) => { problem.textContent = r.warning; })));
    const set = a.state !== 'unset';
    const line: (Node | string | undefined)[] = [];
    if (a.auth === 'key') {
      const input = inputs.get(a.vendor) ?? h('input', { type: 'password', autocomplete: 'off', spellcheck: false, 'aria-label': `API key for ${a.label}` });
      inputs.set(a.vendor, input);
      input.placeholder = set ? 'Saved. Paste a new key to replace it.' : 'Paste the API key';
      const save = (): void => {
        if (!input.value.trim()) return;
        run(call('saveKey', { vendor: a.vendor, key: input.value }).then(() => { input.value = ''; }));
      };
      input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
      line.push(input, button('Save', save), set ? check : undefined, set ? remove('Remove') : undefined, help || undefined);
    } else if (a.auth === 'signin') {
      if (a.state === 'checking') line.push(button('Cancel sign-in', () => run(call('cancelSignIn', { vendor: a.vendor }))));
      else line.push(button(a.state === 'ok' ? 'Sign in again' : `Continue with ${a.label}`, () => run(call('startSignIn', { vendor: a.vendor }))));
      if (a.state === 'ok' || a.state === 'error') line.push(check, remove('Sign out'));
      if (a.usageUrl && a.state !== 'unset') line.push(button('Manage usage', () => void bridge.open(a.usageUrl!)));
      line.push(help || undefined);
    } else {
      if (a.local) line.push(button('Models on this computer', () => o.openLocal(again)));
      line.push(check, a.local ? undefined : help || undefined);
    }
    return h('div', { class: 'account', 'data-vendor': a.vendor },
      h('div', {}, h('b', {}, a.via), `: ${a.detail || STATES[a.state]}`),
      h('div', { class: 'line' }, ...line.filter((x): x is Node => Boolean(x))));
  };

  const accounts = h('div', {}, ...o.accounts().map((a) => { const el = row(a); rows.set(a.vendor, el); return el; }));
  const { theme, defaultModel } = o.settings();
  const themeName = h('span', {}, THEMES[theme]?.label ?? '');
  const themes = themeButton(() => o.settings().theme, (id) => {
    themeName.textContent = THEMES[id]?.label ?? '';
    run(call('setSettings', { theme: id }));
  });

  const done = button('Done', closeDialog, { class: 'btn main' });
  show('Settings', [
    h('div', { class: 'scroll' },
      h('h3', {}, 'Accounts'),
      h('p', {}, `Keys and sign-ins stay in ${onMac() ? 'the macOS Keychain' : 'the password keyring of your desktop'} on this computer. So does the key that encrypts your saved chats.`),
      accounts,
      h('h3', {}, 'Model for new chats'),
      h('div', { class: 'line' }, h('span', {}, defaultModel?.label ?? 'Not chosen yet'), button('Change', () => void chooseModel({
        title: 'Model for new chats', accounts: o.accounts(), current: defaultModel, openSettings: again, openLocal: () => o.openLocal(again), goBack: again,
        onPick: (m) => { void call('setSettings', { defaultModel: m }).then(again); },
      }))),
      h('h3', {}, 'Theme'),
      h('div', { class: 'line' }, themeName, themes)),
    problem,
    h('div', { class: 'buttons' }, done),
  ], done);

  onAccount = (a) => {
    const old = rows.get(a.vendor);
    if (!old) return;
    const had = old.contains(document.activeElement);
    const next = row(a);
    rows.set(a.vendor, next);
    old.replaceWith(next);
    if (had) (next.querySelector<HTMLElement>('input, button'))?.focus();
  };
}

export function accountChanged(a: Account): void { onAccount?.(a); }

// Short dialogs

export function confirmDelete(title: string, onYes: () => void): void {
  show('Delete this chat?', [
    h('p', {}, `"${title}" and all its messages will be deleted from this computer. This cannot be undone.`),
    h('div', { class: 'buttons' }, button('Cancel', closeDialog), button('Delete', () => { closeDialog(); onYes(); }, { class: 'btn main' })),
  ]);
}

export function planNotice(a: Account): void {
  show(`You're using your ${a.via}`, [
    h('p', {}, `Chats with models from ${a.label} now count toward the limits of your plan. You can see and manage this usage at any time.`),
    h('div', { class: 'buttons' }, a.usageUrl ? button('Manage usage', () => void bridge.open(a.usageUrl!)) : '', button('Got it', closeDialog, { class: 'btn main' })),
  ]);
}

const KEYS: [string, string][] = [
  ['F2 or Command 2', 'Change the model of this chat'],
  ['F3 or Command 3', 'Open a chat beside this one'],
  ['F4 or Command 4', 'Open Claude Code in a folder'],
  ['F7 or Command N', 'New chat'],
  ['F9 or Command ,', 'Settings: accounts, default model, theme'],
  ['F10 or Command 0', 'Hide or show the list'],
  ['Left, Right', 'Go to the panel on that side, while the command line is empty'],
  ['Tab', 'Go to the next panel'],
  ['Control Tab', 'Go to the next panel, also from Claude Code, which uses Tab itself'],
  ['Up, Down, Enter', 'Move in the list and open a chat, or scroll a chat. At the end, go on to the buttons above and below'],
  ['Arrows, Enter, Escape', 'On a button: go to the next one, press it, or go back to the command line'],
  ['Page Up, Page Down, Home, End', 'Move faster in the list or the chat'],
  ['Command C, Command A', 'Copy the selected text, or select the whole chat'],
  ['Enter', 'Send. Shift Enter starts a new line'],
  ['Escape or Command .', 'Stop the reply'],
  ['Option Command Left, Right', 'Move the divider of this panel'],
  ['Command W', 'Hide this chat panel. Its reply goes on'],
  ['Command Backspace', 'Delete the chat or close Claude Code, while the command line is empty'],
];

export function showHelp(): void {
  const list = h('dl', { class: 'keylist' });
  for (const [k, what] of KEYS) list.append(h('dt', {}, keyNames(k)), h('dd', {}, what));
  show('Keys', [
    h('div', { class: 'scroll' }, list, h('p', {}, keyNames('If the function keys change the volume or the brightness, hold Fn, or use the Command keys. You can drag every divider with the mouse too. A plus sign after a cost means that a reply ended before the vendor reported its use, so the real cost is higher.')),
      !onMac() && h('p', {}, 'In a Claude Code panel, the Control keys go to Claude Code. Copy there with Control Shift C and paste with Control Shift V.')),
    h('div', { class: 'buttons' }, button('Close', closeDialog, { class: 'btn main' })),
  ]);
}
