// The dialog that sets up Ollama and its models.
import type { Fit, LocalModel, LocalState } from '../shared/types.ts';
import { closeDialog, dialogOpen, messageOf, onDialogEnd, show } from './dialogs.ts';
import { button, h } from './dom.ts';
import { bridge, call } from './hub.ts';
import { onMac } from './platform.ts';

const FITS: Record<Fit, string> = { good: 'fits this computer', tight: 'tight, close other apps', big: "too big for this computer's memory" };
const gb = (n: number): string => (n < 1e9 ? `${Math.round(n / 1e6)} MB` : `${(n / 1e9).toFixed(1)} GB`);

let onState: ((s: LocalState) => void) | null = null;
export function localChanged(s: LocalState): void { onState?.(s); }

export function showLocalModels(o: { goBack?: () => void; onUse: (m: LocalModel) => void }): void {
  let state: LocalState | null = null;
  let shape = '';
  let found: LocalModel | null = null;
  let asked: LocalModel | null = null;
  const bars = new Map<string, { bar: HTMLProgressElement; text: HTMLElement }>();

  const problem = h('p', { class: 'bad', role: 'alert' });
  let own = '';
  const say = (): void => { problem.textContent = own || state?.problem || ''; };
  const run = (job: Promise<unknown>): void => {
    own = '';
    say();
    job.catch((e: unknown) => { own = messageOf(e); say(); });
  };

  const program = h('div', { class: 'line' });
  const room = h('p', {});
  const models = h('div', {});
  const answer = h('div', {});
  const name = h('input', { type: 'text', placeholder: 'Another model, for example qwen3.5:4b', 'aria-label': 'Name of another model', spellcheck: false, autocomplete: 'off' });
  const lookUp = (): void => {
    if (!name.value.trim()) return;
    run(call('findLocalModel', { name: name.value }).then((m) => { found = m; draw(true); }));
  };
  name.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); lookUp(); } };

  /** Buttons are remembered by name, so the keyboard stays on the same one after a redraw. */
  const key = (id: string, label: string, fn: () => void, more: Record<string, unknown> = {}): HTMLButtonElement => button(label, fn, { 'data-key': id, ...more });

  const progress = (id: string, label: string): HTMLElement => {
    const bar = h('progress', { max: 1, 'aria-label': label });
    const text = h('span', {});
    bars.set(id, { bar, text });
    return h('span', { class: 'progress' }, bar, text);
  };
  const setProgress = (id: string, p: { done: number; total: number; step: string }): void => {
    const b = bars.get(id);
    if (!b) return;
    if (p.step === 'downloading' && p.total) b.bar.value = p.done / p.total;
    else b.bar.removeAttribute('value');
    b.text.textContent = { waiting: 'Starting', downloading: p.total ? `${gb(p.done)} of ${gb(p.total)}` : gb(p.done), checking: 'Checking and installing' }[p.step] ?? '';
  };

  const row = (m: LocalModel, ...buttons: (Node | false)[]): HTMLElement =>
    h('div', { class: 'model', 'data-model': m.name },
      h('div', {}, h('b', {}, m.label), m.label === m.name ? '' : ` ${m.name}`),
      h('div', { class: `fit ${m.fit}` }, [m.about, gb(m.size), FITS[m.fit]].filter(Boolean).join(', ')),
      h('div', { class: 'line' }, ...buttons));

  const offer = (s: LocalState, m: LocalModel): HTMLElement => {
    if (s.downloads.some((d) => d.name === m.name)) return row(m, progress(m.name, `Download of ${m.label}`), key(`cancel ${m.name}`, 'Cancel', () => run(call('cancelLocalModel', { name: m.name }))));
    return row(m,
      key(`get ${m.name}`, m.fit === 'big' ? 'Download anyway' : 'Download', () => run(call('getLocalModel', { name: m.name })), { disabled: s.program !== 'running' }),
      key(`about ${m.name}`, 'About', () => void bridge.open(`https://ollama.com/${m.name.includes('/') ? '' : 'library/'}${m.name}`)));
  };

  const installed = (m: LocalModel): HTMLElement => {
    if (asked?.name === m.name) {
      return row(m, h('span', {}, `Remove it from this computer and free ${gb(m.size)}?`),
        key(`yes ${m.name}`, 'Remove', () => { asked = null; run(call('removeLocalModel', { name: m.name })); draw(true); }),
        key(`no ${m.name}`, 'Keep', () => { asked = null; draw(true); focus(`remove ${m.name}`); }));
    }
    return row(m,
      key(`use ${m.name}`, 'New chat', () => { finish(); o.onUse(m); }),
      key(`remove ${m.name}`, 'Remove...', () => { asked = m; draw(true); focus(`no ${m.name}`); }));
  };

  const body = h('div', { class: 'scroll' }, program, room, models, h('div', { class: 'line' }, name, button('Look up', lookUp)), answer,
    h('p', {}, 'Your messages to these models stay on this computer. Each model has its own licence, shown on its page. Downloads go on when you close this dialog. If you quit, they stop, and the next try goes on from there.'));

  const focus = (id: string): void => { document.querySelector<HTMLElement>(`[data-key="${CSS.escape(id)}"]`)?.focus(); };

  function draw(force = false): void {
    const s = state;
    if (!s) return;
    say();
    room.textContent = `This computer has ${Math.round(s.memory / 2 ** 30)} GB of memory and ${gb(s.free)} of free disk space.`;
    // Only progress changes many times a second. Rebuilding a button then would lose a click on it.
    const next = JSON.stringify([s.program, s.install?.step, s.models, s.suggested.map((m) => m.name), s.downloads.map((d) => d.name)]);
    if (force || next !== shape) {
      shape = next;
      const focused = (document.activeElement as HTMLElement | null)?.dataset.key;
      const inside = focused !== undefined && body.contains(document.activeElement);
      bars.clear();
      program.replaceChildren(...programLine(s));
      const list = s.suggested.map((m) => offer(s, m));
      // A download that was started by name is in neither list.
      const other = s.downloads.filter((d) => d.name !== found?.name && !s.suggested.some((m) => m.name === d.name))
        .map((d) => offer(s, { name: d.name, label: d.name, about: '', size: d.total, fit: 'good' }));
      models.replaceChildren(
        ...(s.models.length ? [h('h3', {}, 'On this computer'), ...s.models.map(installed)] : []),
        ...(other.length ? [h('h3', {}, 'Downloading'), ...other] : []),
        h('h3', {}, 'Models to download'), ...list);
      const have = found && s.models.some((m) => m.name === found!.name);
      answer.replaceChildren(...(found && !have ? [offer(s, found)] : have ? [h('p', {}, `${found!.name} is on this computer.`)] : []));
      if (inside) {
        focus(focused);
        // The button may be gone, for example after Download became Cancel.
        const model = focused.split(' ')[1];
        if (document.activeElement === document.body) (model ? body.querySelector<HTMLElement>(`[data-model="${CSS.escape(model)}"] button:not(:disabled)`) : null)?.focus();
        if (document.activeElement === document.body) (program.querySelector<HTMLElement>('button') ?? done).focus();
      }
    }
    if (s.install) setProgress('ollama', s.install);
    for (const d of s.downloads) setProgress(d.name, d);
  }

  function programLine(s: LocalState): (Node | string)[] {
    const site = key('site', "Ollama's website", () => void bridge.open('https://ollama.com'));
    switch (s.program) {
      case 'missing': return [
        h('p', {}, 'Ollama is not installed. It is a free program that runs open models on this computer. '
          + (onMac() ? 'Polymander downloads it from ollama.com, about 240 MB, checks that it is signed by Ollama, puts it in Applications and starts it.'
            : 'Polymander downloads it from the release page of Ollama, about 1.8 GB, checks that the download is complete and unchanged, puts it in your home folder and starts it. It does not need an administrator password.')),
        key('install', 'Get Ollama', () => run(call('installOllama', {})), { class: 'btn main' }), site];
      case 'installing': return [h('span', {}, 'Getting Ollama'), progress('ollama', 'Download of Ollama'),
        ...(s.install?.step === 'downloading' ? [key('stop', 'Cancel', () => run(call('cancelOllama', {})))] : [])];
      case 'stopped': return [h('span', {}, 'Ollama is installed but not running.'), key('start', 'Start Ollama', () => run(call('startOllama', {})), { class: 'btn main' })];
      case 'starting': return [h('span', {}, onMac() ? 'Starting Ollama. macOS or Ollama may ask you something.' : 'Starting Ollama.')];
      case 'running': return [h('span', {}, 'Ollama is running.'), site];
    }
  }

  const refresh = async (): Promise<void> => { state = await call('getLocal', {}); if (onState === listener) draw(); };
  const listener = (s: LocalState): void => { state = s; draw(); };
  const done = button('Done', closeDialog, { class: 'btn' });
  show('Open models on this computer', [body, problem, h('div', { class: 'buttons' }, done)], done, o.goBack ?? null);
  // Ollama can also be started or stopped outside this app.
  const timer = setInterval(() => { if (dialogOpen()) void refresh().catch(() => {}); }, 3000);
  const finish = onDialogEnd(() => { clearInterval(timer); if (onState === listener) onState = null; });
  onState = listener;
  run(refresh().then(() => { (program.querySelector<HTMLElement>('.main') ?? models.querySelector<HTMLElement>('button:not(:disabled)'))?.focus(); }));
}
