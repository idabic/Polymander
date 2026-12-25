// A theme is only colours, fonts, borders and spacing. To add one, add an entry here.

export interface Theme {
  label: string;
  /** Tells macOS which scroll bars and form controls to draw. */
  scheme: 'light' | 'dark';
  vars: Record<string, string>;
}

const MONO = "'IBM Plex Mono', Menlo, monospace";

export const THEMES: Record<string, Theme> = {
  blue: {
    label: 'Blue 1994', scheme: 'dark',
    vars: {
      font: MONO, size: '14px', page: '#000000', gap: '6px', focus: '#FFFFFF',
      bar: '#00A3A3', barInk: '#001018', line: '#3FA9C9',
      panel: '#0A1A8C', ink: '#BFF4FF', border: '3px double #7FE3F5', r: '0px', r2: '0px', bevel: 'none',
      drive: '#0A1A8C', path: '#00A3A3', pathInk: '#001018', head: '#FFE85C', rowpad: '5px',
      sel: '#00B3B3', selInk: '#001018', ok: '#7CFFB0', wait: '#FFE85C', bad: '#FFB3A8',
      cmd: '#000000', cmdInk: '#E6E6E6', keys: '#000000', kgap: '4px', kbg: '#00A3A3', kink: '#001018', knum: '#001018', kborder: '0 solid transparent', term: '#000000',
      dlg: '#D3D3D3', dlgInk: '#111111', dlgLine: '#6F6F6F', dlgBorder: '3px double #111111', dlgSel: '#00A3A3', dlgSelInk: '#001018', dlgBad: '#8C1010',
    },
  },
  grey: {
    label: 'Grey 2002', scheme: 'light',
    vars: {
      font: 'Tahoma, Verdana, sans-serif', size: '13px', page: '#D6D3CB', gap: '6px', focus: '#12307A',
      bar: '#D6D3CB', barInk: '#111111', line: '#9A968C',
      panel: '#FFFFFF', ink: '#111111', border: '1px solid #7A776F', r: '0px', r2: '0px', bevel: 'inset 1px 1px 0 #FFFFFF, inset -1px -1px 0 #7A776F',
      drive: '#D6D3CB', path: '#12307A', pathInk: '#FFFFFF', head: '#55524A', rowpad: '4px',
      sel: '#12307A', selInk: '#FFFFFF', ok: '#0B6B2E', wait: '#8A4B00', bad: '#A01515',
      cmd: '#FFFFFF', cmdInk: '#111111', keys: '#D6D3CB', kgap: '3px', kbg: '#D6D3CB', kink: '#111111', knum: '#12307A', kborder: '1px solid #7A776F', term: '#1E1E1E',
      dlg: '#E4E1DA', dlgInk: '#111111', dlgLine: '#858177', dlgBorder: '1px solid #55524A', dlgSel: '#12307A', dlgSelInk: '#FFFFFF', dlgBad: '#A01515',
    },
  },
  modern: {
    label: 'Modern', scheme: 'dark',
    vars: {
      font: 'Inter, -apple-system, sans-serif', size: '13px', page: '#17191D', gap: '10px', focus: '#8FB0FF',
      bar: '#17191D', barInk: '#E9EBEE', line: '#33373E',
      panel: '#1D2025', ink: '#E9EBEE', border: '1px solid #33373E', r: '6px', r2: '10px', bevel: 'none',
      drive: '#1D2025', path: '#24282F', pathInk: '#C3C8D0', head: '#A2A9B4', rowpad: '8px',
      sel: '#2F5FD0', selInk: '#FFFFFF', ok: '#6FD39B', wait: '#F2B964', bad: '#FF9C94',
      cmd: '#1D2025', cmdInk: '#E9EBEE', keys: '#17191D', kgap: '8px', kbg: '#24282F', kink: '#E9EBEE', knum: '#8FB0FF', kborder: '1px solid #33373E', term: '#17191D',
      dlg: '#24282F', dlgInk: '#E9EBEE', dlgLine: '#5A616D', dlgBorder: '1px solid #454B55', dlgSel: '#2F5FD0', dlgSelInk: '#FFFFFF', dlgBad: '#FF9C94',
    },
  },
};

export const DEFAULT_THEME = 'blue';

export function applyTheme(name: string): void {
  const theme = THEMES[name] ?? THEMES[DEFAULT_THEME]!;
  const root = document.documentElement;
  for (const [k, v] of Object.entries(theme.vars)) root.style.setProperty(`--${k}`, v);
  root.style.colorScheme = theme.scheme;
  root.dataset.theme = THEMES[name] ? name : DEFAULT_THEME;
}
