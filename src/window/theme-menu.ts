// One "Theme" button that opens a small menu with the themes.
import { button, h } from './dom.ts';
import { THEMES } from './themes.ts';

let count = 0;

export function themeButton(current: () => string, pick: (id: string) => void): HTMLElement {
  const id = `themes-${++count}`;
  const items = Object.entries(THEMES).map(([name, t]) => h('button', {
    type: 'button', class: 'item', role: 'menuitemradio', 'data-theme-id': name,
    onclick: () => { close(); pick(name); },
  }, t.label));
  const menu = h('div', { class: 'menu', id, role: 'menu', 'aria-label': 'Theme', popover: 'auto' }, ...items);
  const open = button('Theme', () => (menu.matches(':popover-open') ? close() : show()), { 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': id });

  const show = (): void => {
    items.forEach((el) => el.setAttribute('aria-checked', String(el.dataset.themeId === current())));
    menu.showPopover();
    const at = open.getBoundingClientRect();
    const size = menu.getBoundingClientRect();
    const below = at.bottom + size.height + 4 <= innerHeight;
    menu.style.left = `${Math.max(4, Math.min(at.left, innerWidth - size.width - 4))}px`;
    menu.style.top = `${below ? at.bottom + 2 : at.top - size.height - 2}px`;
    (items.find((el) => el.dataset.themeId === current()) ?? items[0])?.focus();
  };
  const close = (): void => { menu.hidePopover(); open.focus(); };

  menu.addEventListener('toggle', () => open.setAttribute('aria-expanded', String(menu.matches(':popover-open'))));
  menu.onkeydown = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
    if (to !== undefined) items[(to + items.length) % items.length]!.focus();
    else if (['Escape', 'ArrowLeft', 'Tab'].includes(e.key)) close();
    else if (e.key === 'Enter' || e.key === ' ') (document.activeElement as HTMLElement).click();
    // Nothing else may happen while the menu is open, such as F-keys opening a dialog under it.
    e.preventDefault();
    e.stopPropagation();
  };
  open.onkeydown = (e) => {
    if (e.key !== 'ArrowDown' || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    show();
  };
  return h('span', { class: 'theme' }, open, menu);
}
