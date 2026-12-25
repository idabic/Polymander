// Drives the built app. The hub runs here with fake vendors that the window has never heard of,
// so this also shows that a vendor can be added without changing the window.
// Pictures go to the folder in SHOTS, if it is set. APP can name the program inside a packaged app.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { MemorySecrets } from '../src/hub/secrets.ts';
import { startHub } from '../src/hub/server.ts';
import { Ollama } from '../src/hub/vendors/ollama.ts';
import { FakeOllama } from './fake-ollama.ts';
import { FakeVendor } from './fake-vendor.ts';
import { forgetKey } from './forget-key.ts';

const root = join(import.meta.dirname, '..');
const secrets = new MemorySecrets();
const home = mkdtempSync(join(tmpdir(), 'aic-'));
const red = new FakeVendor('red', 'Red');
const vendors = [red, new FakeVendor('plan', 'Violet', 'plan'), new FakeVendor('free', 'Green', 'free')];
const problems = [];
let program = join(import.meta.dirname, 'fake-claude.sh');
const findClaude = async () => program;
const installed = join(home, 'claude');
const installClaude = [join(import.meta.dirname, 'fake-install.sh'), installed];

async function launch(dir) {
  const app = await _electron.launch({ executablePath: process.env.APP || electronPath, args: process.env.APP ? [] : [root], env: { ...process.env, POLYMANDER_HOME: dir, ...(!process.env.REAL_FOCUS && { POLYMANDER_BACKGROUND: '1' }) } });
  const page = await app.firstWindow();
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
  page.setDefaultTimeout(8000);
  // The window opens in the background, so it does not take the keyboard from someone who is working. It only believes it has the focus.
  if (!process.env.REAL_FOCUS) await (await page.context().newCDPSession(page)).send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await page.waitForSelector('.pane');
  return { app, page };
}
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`) }); };
const step = async (name, job) => { await job(); console.log(`ok  ${name}`); };
const widths = (page) => page.locator('.panel').evaluateAll((all) => all.map((p) => Math.round(p.getBoundingClientRect().width)));
const active = (page) => page.locator('.panel.active').getAttribute('aria-label');
// Themes have different borders and gaps, so widths may differ by a few pixels.
const same = (a, b, about, by = 2) => a.forEach((n, i) => assert.ok(Math.abs(n - b[i]) <= by, `${about}: ${a} and ${b}`));

let hub = await startHub({ dir: home, secrets, vendors: () => vendors, findClaude, installClaude });
let { app, page } = await launch(home);
const keys = async (...all) => { for (const k of all) await page.keyboard.press(k); };
const type = (t) => page.keyboard.type(t);

try {
  await step('keyboard: first message asks for a model, then sends', async () => {
    await type('What is a commander?');
    await keys('Enter');
    await page.waitForSelector('.choice');
    assert.equal(await page.locator('.choice').count(), 6);
    await type('red two');
    assert.equal(await page.locator('.choice').count(), 1);
    await keys('Enter');
    await page.waitForSelector('.msg.assistant.done');
    assert.match(await page.locator('.msg.assistant').innerText(), /red-two saw 1 messages/);
    assert.match(await page.locator('.msg.assistant header').innerText(), /120 tok, \$0\.013/);
    assert.equal(await page.locator('#text').inputValue(), '');
  });

  await step('keyboard: F2 changes the model and the new one sees the chat', async () => {
    await keys('F2');
    await page.waitForSelector('.choice');
    await type('violet one');
    await keys('Enter');
    await page.waitForFunction(() => document.querySelector('.pane .path').textContent.includes('Violet one'));
    await type('Go on');
    await keys('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.msg.assistant.done').length === 2);
    assert.match(await page.locator('.msg.assistant').last().innerText(), /saw 3 messages/);
    assert.match(await page.locator('#plan').innerText(), /Using Violet test/);
    assert.match(await page.locator('#list .row').first().innerText(), /\$0\.013 \+ 120 tok/);
  });

  await step('keyboard: F7 opens a new chat, Escape stops a reply and keeps the text', async () => {
    await keys('F7');
    await page.waitForFunction(() => document.querySelector('.pane strong').textContent === 'New chat');
    await type('slow story');
    await keys('Enter');
    await page.waitForFunction(() => document.querySelector('.msg.assistant')?.textContent.includes('word5'));
    assert.match(await page.locator('#list .row').first().innerText(), /writing/);
    await keys('Escape');
    await page.waitForSelector('.msg.assistant.stopped');
    assert.match(await page.locator('.msg.assistant').innerText(), /word1 word2[\s\S]*You stopped this reply/);
  });

  await step('keyboard: Tab, arrows and Enter open a chat from the list', async () => {
    await keys('Tab');
    assert.equal(await active(page), 'Chats');
    await keys('ArrowDown', 'Enter');
    await page.waitForFunction(() => document.querySelector('.pane strong').textContent === 'What is a commander?');
    assert.equal(await active(page), 'What is a commander?');
  });

  await step('keyboard: F3 puts three chats beside each other', async () => {
    await keys('F3');
    await page.waitForSelector('.choice');
    await type('slow');
    await keys('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.pane').length === 2);
    await keys('F3');
    await page.waitForSelector('.choice');
    await keys('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.pane').length === 3);
    await type('slow again');
    assert.match(await page.locator('#prompt').innerText(), /^3: New chat/);
    await keys('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.pane')[2].textContent.includes('word5'));
    assert.ok((await widths(page)).every((w) => w > 120));
  });

  await step('themes change at once and keep the layout', async () => {
    const before = await widths(page);
    for (const [id, label] of [['blue', 'Blue 1994'], ['grey', 'Grey 2002'], ['modern', 'Modern']]) {
      await page.locator('#bar').getByRole('button', { name: 'Theme' }).click();
      assert.equal(await page.locator('#bar [role=menuitemradio]:visible').count(), 3);
      if (id === 'grey') await shot(page, 'theme-menu');
      await page.locator('#bar').getByRole('menuitemradio', { name: label }).click();
      await page.waitForFunction((t) => document.documentElement.dataset.theme === t, id);
      same(await widths(page), before, label, 12);
      await shot(page, `three-chats-${id}`);
    }
  });

  const spot = () => page.evaluate(() => { const a = document.activeElement; return a.id === 'text' ? 'command line' : a.textContent; });
  await step('arrow keys: list, panels, buttons, the Theme menu and dialogs', async () => {
    // After a click in the list, the arrows stay in the list.
    await page.locator('#list .row').first().click();
    assert.equal(await active(page), 'Chats');
    await page.waitForFunction(() => document.querySelector('#list .row').getAttribute('aria-selected') === 'true');
    const marked = () => page.locator('#list .row[aria-selected=true]').getAttribute('data-chat');
    const first = await marked();
    await keys('ArrowDown');
    await page.waitForFunction((id) => document.querySelector('#list .row[aria-selected=true]').dataset.chat !== id, first);
    await keys('ArrowUp');
    assert.equal(await marked(), first);
    // Left and Right go through the panels and stop at the ends.
    const names = [await active(page)];
    for (let i = 0; i < 4; i++) { await keys('ArrowRight'); names.push(await active(page)); }
    assert.equal(new Set(names).size, 4);
    assert.equal(names[3], names[4]);
    for (let i = 0; i < 4; i++) await keys('ArrowLeft');
    assert.equal(await active(page), 'Chats');
    // Up from the first line: the list's own button, then the bar at the top.
    await keys('Home', 'ArrowUp');
    assert.equal(await spot(), 'New');
    await keys('ArrowUp');
    assert.ok(await page.evaluate(() => document.querySelector('#bar').contains(document.activeElement)));
    for (let i = 0; i < 8 && await spot() !== 'Theme'; i++) await keys('ArrowRight');
    await keys('Enter', 'Home', 'ArrowDown', 'Enter');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'grey');
    assert.equal(await spot(), 'command line');
    // Down past the last line reaches the function keys, and Escape or typing goes back.
    await keys('End', 'ArrowDown', 'ArrowDown');
    assert.ok(await page.evaluate(() => document.querySelector('#keys').contains(document.activeElement)));
    await keys('ArrowRight', 'Escape');
    assert.equal(await spot(), 'command line');
    // With text in the command line, the arrows move in the text.
    await type('ac');
    await keys('ArrowLeft');
    await type('b');
    assert.equal(await page.locator('#text').inputValue(), 'abc');
    await page.locator('#text').fill('');
    // Settings by arrows only, with the menu in it.
    await keys('F9');
    await page.waitForSelector('.account');
    const seen = new Set();
    for (let i = 0; i < 12; i++) { seen.add(await spot()); await keys('ArrowUp'); }
    assert.ok(seen.has('Theme') && seen.has('Change') && seen.has('Check'), [...seen].join());
    for (let i = 0; i < 20 && await spot() !== 'Theme'; i++) await keys('ArrowDown');
    await keys('Enter', 'End', 'Escape');
    assert.equal(await page.locator('dialog').evaluate((d) => d.open), true);
    await keys('Enter', 'End', 'Enter');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'modern');
    await keys('Escape');
    await keys('F1');
    await page.waitForSelector('.keylist');
    await keys('Escape');
    // From the search field of a list, past the last line, to the buttons and back.
    await keys('F2');
    await page.waitForSelector('.choice');
    const count = await page.locator('.choice').count();
    for (let i = 0; i < count; i++) await keys('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BUTTON');
    await keys('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'INPUT');
    await keys('Escape');
  });

  await step('text can be selected everywhere, survives redraws, and has a right-click menu', async () => {
    const drag = async (from, to) => {
      const a = await from.boundingBox();
      const b = await to.boundingBox();
      await page.mouse.move(a.x + 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + Math.min(b.width, 120), b.y + b.height / 2, { steps: 6 });
      await page.mouse.up();
      return page.evaluate(() => getSelection().toString());
    };
    const pane = page.locator('.pane', { hasText: 'red-two saw 1' });
    assert.match(await drag(pane.locator('.msg header b').first(), pane.locator('.msg .text').nth(1)), /You[\s\S]*What is a commander\?[\s\S]*red-two/);
    // Command C must reach macOS. It stops here, so the test leaves the real clipboard alone.
    await page.evaluate(() => window.addEventListener('keydown', (e) => { if (e.key === 'c' && e.metaKey) { window.copyKey = [e.defaultPrevented, getSelection().toString().length > 10]; e.preventDefault(); } }));
    await keys('Meta+c');
    assert.deepEqual(await page.evaluate(() => window.copyKey), [false, true]);
    // The right-click menu, without showing it on the screen.
    await app.evaluate(({ Menu }) => {
      const build = Menu.buildFromTemplate;
      globalThis.shown = [];
      Menu.buildFromTemplate = (t) => { const m = build.call(Menu, t); m.popup = () => { globalThis.shown.push(m.items.filter((i) => i.enabled).map((i) => i.label || i.type)); }; return m; };
    });
    await pane.locator('.msg .text').nth(1).click({ button: 'right', position: { x: 10, y: 8 } });
    await page.locator('#text').click({ button: 'right' });
    await page.waitForTimeout(200);
    const [onText, onField] = await app.evaluate(() => globalThis.shown);
    assert.deepEqual(onText, ['Copy', 'separator', 'Select Whole Chat']);
    assert.ok(onField.includes('Select All'), String(onField));
    // A list line: dragging selects and does not open the chat.
    const panes = await page.locator('.pane strong').allInnerTexts();
    const row = page.locator('#list .row').first();
    assert.ok((await drag(row.locator('span').first(), row.locator('span').nth(1))).length > 2);
    assert.deepEqual(await page.locator('.pane strong').allInnerTexts(), panes);
    await page.locator('#prompt').click();
    // A selection in a message stays while another reply is being written, and the text catches up after it.
    await pane.locator('.msg').first().click();
    await keys('Meta+a');
    assert.match(await page.evaluate(() => getSelection().toString()), /What is a commander\?[\s\S]*Go on/);
    await page.waitForTimeout(500);
    assert.match(await page.evaluate(() => getSelection().toString()), /What is a commander\?[\s\S]*Go on/);
    // In Settings too.
    await page.locator('#prompt').click();
    await keys('F9');
    await page.waitForSelector('.account');
    assert.match(await drag(page.locator('.account b').first(), page.locator('.account b').first()), /Red/);
    assert.equal(await page.locator('dialog').evaluate((d) => d.open), true);
    await keys('Escape');
  });

  await step('dividers move with the mouse and with the keys', async () => {
    const [list, first] = await widths(page);
    const box = await page.locator('.divider').first().boundingBox();
    await page.mouse.move(box.x + 6, box.y + 100);
    await page.mouse.down();
    await page.mouse.move(box.x - 94, box.y + 100, { steps: 5 });
    await page.mouse.up();
    const [list2, first2, ...rest] = await widths(page);
    assert.ok(Math.abs(list - list2 - 100) <= 3 && Math.abs(first2 - first - 100) <= 3, `${list} ${list2} ${first} ${first2}`);
    await page.locator('.divider').nth(1).focus();
    await keys('ArrowLeft', 'ArrowLeft');
    const third = await widths(page);
    assert.ok(third[1] < first2 && third[2] > rest[0]);
    await page.locator('#text').focus();
    await keys('Meta+Alt+ArrowLeft');
    assert.notDeepEqual(await widths(page), third);
  });

  await step('hiding a panel or the list does not stop a reply', async () => {
    const chat = page.locator('#list .row', { hasText: 'slow again' });
    await page.locator('.pane').nth(2).getByRole('button', { name: 'Hide' }).click();
    assert.equal(await page.locator('.pane').count(), 2);
    assert.match(await chat.innerText(), /writing/);
    await keys('F10');
    assert.equal(await page.locator('#list').count(), 0);
    await keys('F10');
    await chat.click();
    await page.waitForFunction(() => document.querySelector('.pane.target').textContent.includes('word40'));
    await page.locator('.pane.target').getByRole('button', { name: 'Stop' }).click();
    await page.waitForSelector('.pane.target .msg.stopped');
  });

  await step('a problem is shown in the chat', async () => {
    await type('fail now');
    await keys('Enter');
    await page.waitForSelector('.pane.target .msg.error');
    assert.match(await page.locator('.pane.target .msg.error').innerText(), /Some words[\s\S]*did not accept the key/);
    assert.match(await page.locator('.pane.target .foot').innerText(), /problem/);
  });

  await step('mouse only: new chat, model, send, open beside, settings, delete', async () => {
    await page.locator('#list').getByRole('button', { name: 'New' }).click();
    await page.waitForFunction(() => document.querySelector('.pane.target strong').textContent === 'New chat');
    await page.locator('.pane.target').getByRole('button', { name: 'Model' }).click();
    await page.locator('.choice', { hasText: 'Green one' }).click();
    await page.waitForFunction(() => document.querySelector('.pane.target .path').textContent.includes('Green one'));
    await page.locator('#text').fill('Hello <b>there</b> `x`');
    await page.locator('#send').click();
    await page.waitForSelector('.pane.target .msg.done.assistant');
    assert.equal(await page.locator('.msg b b').count(), 0);
    await page.locator('#bar').getByRole('button', { name: 'Open beside' }).click();
    await page.locator('.choice', { hasText: 'slow story' }).or(page.locator('.choice', { hasText: 'slow again' })).first().click();
    await page.waitForFunction(() => document.querySelectorAll('.pane').length === 3);
    await page.locator('#keys button', { hasText: 'Settings' }).click();
    await page.waitForSelector('.account');
    assert.equal(await page.locator('.account').count(), 3);
    await shot(page, 'settings-modern');
    await page.locator('dialog').getByRole('button', { name: 'Theme' }).click();
    await shot(page, 'theme-menu-settings');
    await page.locator('dialog').getByRole('menuitemradio', { name: 'Blue 1994' }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'blue');
    await page.locator('dialog').getByRole('button', { name: 'Done' }).click();
    const rows = await page.locator('#list .row').count();
    await page.locator('#list .row', { hasText: 'Hello' }).click();
    await page.locator('#list').getByRole('button', { name: 'Delete' }).click();
    await page.locator('dialog').getByRole('button', { name: 'Delete' }).click();
    await page.waitForFunction((n) => document.querySelectorAll('#list .row').length === n - 1, rows);
  });

  const screen = (words) => page.waitForFunction((w) => [...document.querySelectorAll('.terminal .xterm-rows')].some((x) => x.textContent.replace(/\u00a0/g, ' ').includes(w)), words);
  await step('Claude Code panel: keyboard, own keys, hide, theme, end and continue', async () => {
    const work = join(home, 'demo');
    mkdirSync(work);
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, work);
    while (await page.locator('.pane').count() > 1) await keys('Meta+w');
    // The projects folder is selected already.
    await keys('F4');
    await page.waitForSelector('.choice');
    assert.match(await page.locator('.choice[aria-selected=true]').innerText(), /Projects/);
    await shot(page, 'claude-code-folder');
    await keys('Enter');
    await screen('FAKE CLAUDE args=[] folder=[projects]');
    await type('quit'); await keys('Enter');
    await screen('Press Enter to start it');
    await page.locator('.pane.target').getByRole('button', { name: 'Close' }).click();
    await page.locator('dialog').getByRole('button', { name: 'Close it' }).click();
    await page.waitForFunction(() => !document.querySelector('.terminal'));
    await keys('F4');
    await page.waitForSelector('.choice');
    await type('another');
    await keys('Enter');
    await screen('FAKE CLAUDE args=[] folder=[demo]');
    assert.equal(await active(page), 'Claude Code, demo');
    // Tab, arrows and letters belong to Claude Code here.
    await type('a');
    await keys('Tab');
    await type('b');
    await keys('Enter');
    await screen("got $'a\\tb'");
    assert.equal(await active(page), 'Claude Code, demo');
    await shot(page, 'claude-code-blue');
    await keys('Control+Tab');
    assert.equal(await active(page), 'Chats');
    await keys('Control+Shift+Tab');
    assert.equal(await active(page), 'Claude Code, demo');
    await type('back');
    await keys('Enter');
    await screen('got back');
    // Command 0 still works from inside the terminal, and the terminal gets the new size.
    const sizes = (n) => page.waitForFunction((k) => new Set(document.querySelector('.terminal .xterm-rows').textContent.replace(/\u00a0/g, ' ').match(/\d+ \d+/g)).size >= k, n);
    await type('size'); await keys('Enter');
    await sizes(1);
    await keys('Meta+0');
    await page.waitForTimeout(300);
    await type('size'); await keys('Enter');
    await sizes(2);
    await keys('Meta+0');
    // Hidden, it goes on and keeps its screen.
    await keys('Meta+w');
    assert.equal(await page.locator('.terminal').count(), 0);
    await page.locator('#list .row', { hasText: 'demo' }).click();
    await screen('got back');
    await type('quit'); await keys('Enter');
    await screen('Press Enter to start it');
    await keys('c');
    await screen('args=[--continue]');
  });

  await step('Claude Code panel: mouse only, not installed, and close', async () => {
    program = null;
    await type('quit'); await keys('Enter');
    await screen('Press Enter to start it');
    await page.locator('.pane.target .foot').getByRole('button', { name: 'Start' }).click();
    await screen('not installed on this computer');
    assert.equal(await page.locator('.pane.target').getByRole('button', { name: 'Install page' }).count(), 1);
    await shot(page, 'claude-code-missing');
    program = join(import.meta.dirname, 'fake-claude.sh');
    await page.locator('.pane.target .foot').getByRole('button', { name: 'Look again' }).click();
    await screen('FAKE CLAUDE');
    // Install it with the mouse, and then again with the keyboard.
    for (const press of [() => page.locator('.pane.target .foot').getByRole('button', { name: 'Install Claude Code' }).click(), () => keys('Enter')]) {
      program = null;
      await type('quit'); await keys('Enter');
      await screen('Press Enter to start it');
      await keys('Enter');
      await screen('Press Enter to install it here');
      program = installed;
      await press();
      await screen('FAKE CLAUDE args=[] folder=[demo]');
    }
    program = join(import.meta.dirname, 'fake-claude.sh');
    await page.locator('.pane.target').getByRole('button', { name: 'Close' }).click();
    await page.locator('dialog').getByRole('button', { name: 'Close it' }).click();
    await page.waitForFunction(() => !document.querySelector('.terminal') && ![...document.querySelectorAll('#list .row')].some((x) => x.textContent.includes('demo')));
    await type('still a chat');
    assert.equal(await page.locator('#text').inputValue(), 'still a chat');
    await page.locator('#text').fill('');
    await page.locator('#keys button', { hasText: 'Claude Code' }).click();
    await page.locator('.choice', { hasText: 'Another folder' }).click();
    await screen('FAKE CLAUDE args=[] folder=[demo]');
  });

  await step('a hub that comes back is picked up again', async () => {
    await hub.close();
    hub = await startHub({ dir: home, secrets, vendors: () => vendors, findClaude, installClaude });
    await page.waitForFunction(() => document.querySelectorAll('#list .row').length === 4);
    await screen('Press Enter to start it');
    await page.waitForFunction(() => document.querySelector('#notice').hidden);
  });

  await step('layout, chats and theme survive a restart of the app and the hub', async () => {
    await page.waitForTimeout(400);
    const before = await widths(page);
    const text = await page.locator('.pane').allInnerTexts();
    await app.close();
    await hub.close();
    hub = await startHub({ dir: home, secrets, vendors: () => vendors, findClaude, installClaude });
    ({ app, page } = await launch(home));
    await page.waitForFunction((n) => document.querySelectorAll('.pane').length === n, text.length);
    await screen('Press Enter to start it');
    same(await widths(page), before, 'after the restart');
    assert.deepEqual((await page.locator('.pane strong').allInnerTexts()), text.map((x) => x.split('\n')[0]));
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'blue');
  });

  await step('with a Linux keyboard: Control shortcuts, which Claude Code keeps for itself in its panel', async () => {
    const session = await page.context().newCDPSession(page);
    const agent = await page.evaluate(() => navigator.userAgent);
    const reload = async (userAgent) => {
      await session.send('Emulation.setUserAgentOverride', { userAgent });
      await page.reload();
      await page.waitForSelector('#list .row');
    };
    await reload(agent.replace(/\(Mac[^)]*\)/, '(X11; Linux x86_64)'));
    await page.locator('#list .row', { hasText: 'demo' }).click();
    await screen('Press Enter to start it');
    await keys('Enter');
    await screen('FAKE CLAUDE');
    const panes = await page.locator('.pane').count();
    await type('one two');
    await keys('Control+w'); // The terminal deletes a word. The panel stays.
    await keys('Enter');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.pane').count(), panes);
    await screen('got one');
    const before = await widths(page);
    await keys('Alt+Shift+ArrowLeft');
    assert.notDeepEqual(await widths(page), before);
    await keys('Alt+Shift+ArrowRight', 'Control+Tab');
    await keys('Control+n');
    await page.waitForFunction(() => document.querySelector('.pane.target strong').textContent === 'New chat');
    await keys('Control+0');
    assert.equal(await page.locator('#list').count(), 0);
    await keys('Control+0', 'Control+1');
    const help = await page.locator('dialog').innerText();
    assert.match(help, /Control N[\s\S]*Alt Shift Left, Right[\s\S]*Control Shift C/);
    assert.doesNotMatch(help, /Command/);
    await shot(page, 'help-linux');
    await keys('Escape');
    await reload(agent);
  });

  await step('the page cannot reach the network, Node.js or unknown hub methods', async () => {
    assert.equal(await page.evaluate(() => typeof globalThis.require + typeof globalThis.process), 'undefinedundefined');
    assert.equal(await page.evaluate(() => fetch('https://example.com').then(() => 'open', () => 'blocked')), 'blocked');
    problems.length = 0; // The blocked request is logged as an error.
    assert.equal(await page.evaluate(() => window.commander.call('constructor', {}).then(() => 'open', () => 'blocked')), 'blocked');
  });
  await app.close();
  await hub.close();

  await step('Ollama: get it, start it, download, cancel and remove models', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'aic-'));
    const fake = await new FakeOllama().open();
    hub = await startHub({ dir: empty, secrets: new MemorySecrets(), vendors: () => [red, new Ollama(fake.host, fake.options)], findClaude });
    ({ app, page } = await launch(empty));
    const dialog = page.locator('dialog');
    const model = (name) => page.locator(`[data-model="${name}"]`);
    const focused = () => page.evaluate(() => document.activeElement.textContent);
    try {
      // Keyboard only: from Settings to a downloaded model.
      await keys('F9');
      await page.waitForFunction(() => document.querySelector('[data-vendor=ollama]')?.textContent.includes('not installed'));
      for (let i = 0; i < 40 && await focused() !== 'Models on this computer'; i++) await keys('Tab');
      fake.finish = false;
      await keys('Enter');
      await page.waitForFunction(() => document.activeElement.textContent === 'Get Ollama');
      await shot(page, 'ollama-missing');
      assert.equal(await model('qwen3.5:4b').getByRole('button', { name: 'Download' }).isDisabled(), true);
      await keys('Enter');
      await page.waitForFunction(() => document.querySelector('dialog progress')?.value > 0.3);
      assert.equal(await focused(), 'Cancel');
      fake.finish = true;
      await page.waitForFunction(() => document.querySelector('dialog').textContent.includes('Ollama is running'));
      assert.equal(fake.launched.length, 1);
      for (let i = 0; i < 40 && await page.evaluate(() => document.activeElement.dataset.key) !== 'get qwen3.5:4b'; i++) await keys('Tab');
      fake.finish = false;
      await keys('Enter');
      await page.waitForFunction(() => document.querySelector('[data-model="qwen3.5:4b"] progress')?.value > 0.4);
      assert.equal(await focused(), 'Cancel');
      await shot(page, 'ollama-download');
      await keys('Enter');
      await model('qwen3.5:4b').getByRole('button', { name: 'Download' }).waitFor();
      assert.deepEqual(fake.cancelled, ['qwen3.5:4b']);
      await keys('Enter');
      await page.waitForSelector('[data-model="qwen3.5:4b"] progress');
      // It goes on while the dialog is closed.
      await keys('Escape');
      await page.waitForSelector('.account');
      await keys('Escape');
      fake.finish = true;
      await keys('F2');
      await page.waitForSelector('.choice');
      while (!(await page.locator('.choice', { hasText: 'qwen3.5:4b' }).count())) { await dialog.getByRole('button', { name: 'Refresh' }).click(); await page.waitForSelector('.choice'); }

      // Mouse only: another model by name, remove, and a chat with a model.
      await dialog.getByRole('button', { name: 'Models on this computer' }).click();
      await dialog.getByRole('textbox').fill('nosuch');
      await dialog.getByRole('button', { name: 'Look up' }).click();
      await page.waitForFunction(() => document.querySelector('dialog .bad').textContent.includes('no model called nosuch'));
      await dialog.getByRole('textbox').fill('qwen3.5:9b');
      await dialog.getByRole('button', { name: 'Look up' }).click();
      await page.waitForFunction(() => document.querySelectorAll('[data-model="qwen3.5:9b"]').length === 2);
      assert.match(await model('qwen3.5:9b').last().innerText(), /6.5 GB, too big/);
      await model('qwen3.5:9b').last().getByRole('button', { name: 'Download anyway' }).click();
      await model('qwen3.5:9b').getByRole('button', { name: 'Remove...' }).click();
      await model('qwen3.5:9b').getByRole('button', { name: 'Remove', exact: true }).click();
      await model('qwen3.5:9b').getByRole('button', { name: 'Download anyway' }).first().waitFor();
      assert.deepEqual([...fake.models.keys()], ['qwen3.5:4b']);
      await shot(page, 'ollama-ready');
      await model('qwen3.5:4b').getByRole('button', { name: 'New chat' }).click();
      await page.waitForFunction(() => !document.querySelector('dialog').open && document.querySelector('.pane.target .path').textContent.startsWith('qwen3.5:4b'));
      await type('typed at once');
      assert.equal(await page.locator('#text').inputValue(), 'typed at once');
    } catch (e) { await shot(page, 'failure'); throw e; } finally {
      await app.close();
      await hub.close();
      fake.close();
      rmSync(empty, { recursive: true, force: true });
    }
  });

  await step('alone, the app starts its own hub and ends it when it quits', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'aic-'));
    ({ app, page } = await launch(empty));
    await page.waitForFunction(() => document.querySelector('.pane .empty'));
    await keys('F9');
    await page.waitForFunction(() => document.querySelectorAll('.account').length === 5);
    await page.waitForFunction(() => document.querySelector('[data-vendor=ollama]').textContent.match(/not running|not installed|Running/));
    await shot(page, 'settings-real');
    await app.close();
    const { connect } = await import('node:net');
    const gone = await new Promise((r) => { const s = connect(join(empty, 'hub.sock')); s.on('connect', () => r(false)); s.on('error', () => r(true)); });
    assert.ok(gone, 'the hub is still running');
    await forgetKey(empty);
    rmSync(empty, { recursive: true, force: true });
  });

  assert.deepEqual(problems, []);
  console.log('All app checks passed.');
} catch (e) {
  await shot(page, 'failure').catch(() => {});
  console.error(await page.evaluate(() => `focus: ${document.hasFocus()}, on ${document.activeElement?.id || document.activeElement?.tagName}`).catch(() => ''));
  console.error(e, problems);
  process.exitCode = 1;
  await app.close().catch(() => {});
} finally {
  await hub.close().catch(() => {});
  rmSync(home, { recursive: true, force: true });
}
