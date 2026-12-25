// Arrow keys between buttons, fields and panels: each press goes to the nearest one in that direction.

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select, [data-stop]';
export type Direction = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';
export const isArrow = (key: string): key is Direction => /^Arrow(Up|Down|Left|Right)$/.test(key);

/** How far apart two spans are. Zero when they overlap. */
const gap = (a1: number, a2: number, b1: number, b2: number): number => Math.max(0, b1 - a2, a1 - b2);

function nearest(from: DOMRect, all: Element[], to: Direction): HTMLElement | null {
  let best: HTMLElement | null = null;
  let least = Infinity;
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const ahead = { ArrowUp: from.top - r.bottom, ArrowDown: r.top - from.bottom, ArrowLeft: from.left - r.right, ArrowRight: r.left - from.right }[to];
    if (ahead < -4) continue;
    const upDown = to === 'ArrowUp' || to === 'ArrowDown';
    const aside = upDown ? gap(from.left, from.right, r.left, r.right) : gap(from.top, from.bottom, r.top, r.bottom);
    // Left and Right stay in the row.
    if (!upDown && aside > 0) continue;
    const middle = upDown ? Math.abs(from.left - r.left) : Math.abs(from.top - r.top);
    const far = ahead + aside * 2 + middle / 100;
    if (far < least) { least = far; best = el as HTMLElement; }
  }
  return best;
}

/** The next stop from `from` inside `root`. In a list that scrolls, what is in the list comes first. */
export function nextStop(root: Element, from: Element, to: Direction): HTMLElement | null {
  const all = [...root.querySelectorAll(FOCUSABLE)].filter((el) => el !== from && !el.contains(from) && !el.closest('[popover]'));
  const rect = from.getBoundingClientRect();
  const scroller = from.closest('.scroll');
  const near = scroller && nearest(rect, all.filter((el) => scroller.contains(el)), to);
  return near ?? nearest(rect, scroller ? all.filter((el) => !scroller.contains(el)) : all, to);
}

/** Arrow keys in a dialog. Returns whether the key was used. */
export function arrowInDialog(dialog: HTMLElement, e: KeyboardEvent): boolean {
  if (!isArrow(e.key) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing) return false;
  const at = document.activeElement;
  if (!at || !dialog.contains(at)) return false;
  const upDown = e.key === 'ArrowUp' || e.key === 'ArrowDown';
  // In a field with text, Left and Right move the text cursor.
  if (at instanceof HTMLInputElement && at.value && !upDown) return false;
  const next = nextStop(dialog, at, e.key);
  const scroller = dialog.querySelector('.scroll');
  if (upDown && scroller && !at.closest('.scroll')) {
    // A dialog with only text to read, such as the help, scrolls instead.
    const before = scroller.scrollTop;
    if (!scroller.querySelector(FOCUSABLE)) scroller.scrollBy({ top: e.key === 'ArrowUp' ? -48 : 48 });
    if (scroller.scrollTop !== before) return true;
  }
  if (!next) return false;
  next.focus();
  next.scrollIntoView({ block: 'nearest' });
  return true;
}
