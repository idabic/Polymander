// Draws the terminals that run in the hub. A terminal keeps its screen while its panel is hidden.
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import type { TerminalInfo } from '../shared/types.ts';
import { h } from './dom.ts';
import { bridge, call } from './hub.ts';
import { onMac } from './platform.ts';

export const INSTALL_PAGE = 'https://code.claude.com/docs/en/setup';

interface Screen { host: HTMLElement; term: Terminal; end: number; early: { at: number; data: string }[] | null }
const screens = new Map<string, Screen>();

/** Keys that belong to the app even while a terminal has the keyboard. */
export type IsAppKey = (e: KeyboardEvent) => boolean;

export interface TerminalHooks { info: (id: string) => TerminalInfo | undefined; isAppKey: IsAppKey; problem: (e: unknown) => void }

const FONT = '"IBM Plex Mono"';

function colours(): { background: string; foreground: string; cursor: string; selectionBackground: string } {
  const css = getComputedStyle(document.documentElement);
  const get = (name: string): string => css.getPropertyValue(`--${name}`).trim();
  return { background: get('term'), foreground: '#E6E6E6', cursor: '#FFFFFF', selectionBackground: '#4A6FA5' };
}

/** The element that shows a terminal. It is made once and then moved between panels. */
export function screenFor(id: string, hooks: TerminalHooks): HTMLElement {
  const known = screens.get(id);
  if (known) return known.host;

  const host = h('div', { class: 'terminal', 'data-terminal': id });
  const term = new Terminal({
    fontFamily: `${FONT}, Menlo, 'DejaVu Sans Mono', monospace`, fontSize: 13, scrollback: 5000, cursorBlink: true, theme: colours(),
    // Claude Code picks colours for a dark or a light screen, and this keeps them readable if it guesses wrong.
    minimumContrastRatio: 4.5, macOptionClickForcesSelection: true,
    linkHandler: { activate: (_e, url) => void bridge.open(url) },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const screen: Screen = { host, term, end: 0, early: [] };
  screens.set(id, screen);

  term.onData((data) => {
    const state = hooks.info(id)?.state;
    if (state === 'running' || state === 'installing') return void call('terminalInput', { id, data }).catch(hooks.problem);
    const key = data.toLowerCase();
    if (state === 'missing') {
      if (key === '\r') void call('installClaude', { id }).catch(hooks.problem);
      if (key === 'p') void bridge.open(INSTALL_PAGE);
      if (key === 'r') void call('startTerminal', { id }).catch(hooks.problem);
    } else if (key === '\r' || key === 'c') {
      void call('startTerminal', { id, continueLast: key === 'c' }).catch(hooks.problem);
    }
  });
  term.onResize(({ cols, rows }) => void call('terminalResize', { id, cols, rows }).catch(hooks.problem));
  term.attachCustomKeyEventHandler((e) => {
    if (hooks.isAppKey(e)) return false;
    // As in other Linux terminals: Control C belongs to the program, and Control Shift C and V copy and paste.
    if (!onMac() && e.ctrlKey && e.shiftKey && !e.altKey && ['c', 'v'].includes(e.key.toLowerCase())) {
      // Pasting is what the browser part does by itself when nobody else uses this key.
      if (e.type === 'keydown' && e.key.toLowerCase() === 'c' && term.hasSelection()) document.execCommand('copy');
      return false;
    }
    if (e.key === 'Enter' && e.shiftKey) {
      // A terminal sends the same code for Enter and Shift Enter. Claude Code reads this one as a new line.
      if (e.type === 'keydown') term.input('\x1b\r');
      e.preventDefault();
      return false;
    }
    return true;
  });

  const resize = (): void => { if (host.isConnected && host.clientWidth > 20 && host.clientHeight > 20) fit.fit(); };
  void document.fonts.load(`13px ${FONT}`).catch(() => {}).then(async () => {
    // The size of a letter is measured here, so the font has to be there first.
    term.open(host);
    new ResizeObserver(resize).observe(host);
    resize();
    const { output, end } = await call('getTerminal', { id });
    term.write(output);
    screen.end = end;
    const early = screen.early ?? [];
    screen.early = null;
    for (const e of early) terminalOutput(id, e.at, e.data);
    if (wantsFocus === id) term.focus();
  }).catch(hooks.problem);
  return host;
}

export function terminalOutput(id: string, at: number, data: string): void {
  const s = screens.get(id);
  if (!s) return;
  if (s.early) s.early.push({ at, data });
  else if (at >= s.end) {
    s.term.write(data);
    s.end = at + data.length;
  }
}

/** A terminal that is still being set up takes the keyboard when it is ready. */
let wantsFocus: string | null = null;
export function focusTerminal(id: string | null): void {
  wantsFocus = id;
  if (id) screens.get(id)?.term.focus();
}

export function forgetTerminal(id: string): void {
  screens.get(id)?.term.dispose();
  screens.delete(id);
}
export function forgetTerminals(): void { for (const id of [...screens.keys()]) forgetTerminal(id); }

export function recolourTerminals(): void { for (const s of screens.values()) s.term.options.theme = colours(); }
