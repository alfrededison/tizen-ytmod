'use strict';

// The launcher's Modules screen (ui/) in a real Chromium, against the real local
// API: setting and changing the parent PIN, and what it protects.

const test = require('node:test');
const assert = require('node:assert');
const storeLib = require('../service/lib/store');
const { createModStates, createParentPin } = require('../service/lib/modstate');
const modules = require('../service/lib/modules');
const { createServer } = require('../service/lib/server');
const { CHROME, launchChrome, launcherUrl, openPage, KEY } = require('./lib/chromium');

const skip = !CHROME && 'no Chromium found';
const digits = (s) => [...s].map((c) => KEY.d(Number(c)));
const ROWS = '[].map.call(document.querySelectorAll("#settings:not(.hidden) .item"), function (e) { return [].map.call(e.children, function (c) { return c.textContent; }).filter(Boolean).join(": "); })';
const FOCUS = '(document.querySelector("#settings:not(.hidden) .item.focus .name") || { textContent: null }).textContent';
const NOTE = 'document.getElementById("settingsNote").textContent';
const PAD = 'document.getElementById("pin").classList.contains("hidden") ? null : document.getElementById("pinIntro").textContent';
const MESSAGE = 'document.getElementById("pinMessage").textContent';
// The start screen, with the state loaded.
const STARTED = '!!document.querySelector("#splash:not(.hidden)") && document.getElementById("splashScript").textContent !== "…"';

// Resolves { page, parentPin, store }, or null when Chrome could not start.
async function openLauncher(t) {
    // Not from GitHub, which a test machine may not reach, or only slowly.
    t.mock.method(modules, 'listVersions', () => Promise.resolve({ latest: '9.9.9', versions: ['9.9.9'] }));
    const store = storeLib.createStore(null);
    const parentPin = createParentPin(createModStates(null), null);
    const injector = { snapshot: () => ({ phase: 'idle', steps: [], log: [], updatedAt: Date.now() }), log: () => { }, prepare: () => new Promise(() => { }) };
    const api = createServer({ port: 0, injector, store, parentPin, tv: { platformVersion: () => '6.5', uiAppId: () => 'x' }, bundledDir: null });
    const port = await new Promise((r) => api.listen('127.0.0.1', r));
    t.after(() => api.close());
    const chrome = await launchChrome(t, launcherUrl(port));
    if (!chrome.port) {
        t.skip('Chrome could not be started here');
        return null;
    }
    const page = await openPage(t, chrome.port);
    await page.until(STARTED);
    return { page, parentPin, store };
}

test('launcher: the parent PIN is set, asked for, and changed in the Modules screen', { skip }, async (t) => {
    const l = await openLauncher(t);
    if (!l) return;
    const { page, parentPin, store } = l;
    await page.key(KEY.DOWN);
    assert.deepStrictEqual(await page.evaluate(ROWS), ['Screen Time: on · bundled', 'Math Tube: on · bundled', '+ Add a module…: 0/10', 'Parent PIN: not set']);
    await page.key(KEY.DOWN, KEY.DOWN, KEY.DOWN, KEY.ENTER);
    assert.match(await page.evaluate(PAD), /^Choose a 4-digit PIN/);
    await page.key(...digits('1234'));
    assert.strictEqual(await page.evaluate(PAD), 'Enter the PIN again');
    await page.key(...digits('1235'));
    assert.match(await page.evaluate(PAD), /^Choose a 4-digit PIN/);
    assert.match(await page.evaluate(MESSAGE), /differ/);
    assert.strictEqual(parentPin.has(), false);
    await page.key(...digits('12341234'));
    await page.until(NOTE + ' === "PIN saved."');
    assert.strictEqual(parentPin.verify('1234').ok && parentPin.has(), true);
    assert.deepStrictEqual(await page.evaluate('[' + FOCUS + ', ' + ROWS + '[3]]'), ['Parent PIN', 'Parent PIN: change']);

    // Changes go on with the PIN just chosen.
    await page.key(KEY.UP, KEY.UP, KEY.ENTER);
    // With the versions, which come later and take the "Loading..." note away.
    await page.until(FOCUS + ' === "Off" && ' + ROWS + '[3] === "Math Tube 9.9.9: GitHub"');
    await page.key(KEY.ENTER);
    await page.until(NOTE + ' === "Saved."');
    assert.strictEqual(store.get().modules['math-tube'].source, 'off');
    await page.key(KEY.ESC);
    assert.strictEqual(await page.evaluate(FOCUS), 'Math Tube');

    // Opened afresh, the screen asks; then the PIN is changed.
    await page.evaluate('location.reload(); 0');
    await page.until(STARTED);
    await page.key(KEY.DOWN);
    assert.match(await page.evaluate(PAD), /^The modules are protected/);
    await page.key(...digits('0000'));
    await page.until(MESSAGE + ' === "Wrong PIN · 4 tries left"');
    await page.key(...digits('1234'));
    await page.until(ROWS + '.length === 4');
    await page.key(KEY.DOWN, KEY.DOWN, KEY.DOWN, KEY.ENTER, ...digits('98769876'));
    await page.until(NOTE + ' === "PIN saved."');
    assert.deepStrictEqual([parentPin.verify('9876').ok, parentPin.verify('1234').ok], [true, false]);
});

test('launcher: what is wrong with a PIN is said in the TV\'s language', { skip }, async (t) => {
    const l = await openLauncher(t);
    if (!l) return;
    const { page, parentPin } = l;
    assert.strictEqual(parentPin.set('1234'), true);
    await page.evaluate('window.beforeReload = true; location.reload(); 0');
    await page.until('!window.beforeReload && ' + STARTED + ' && T.setLang("vi")');
    await page.key(KEY.DOWN);
    for (const left of [4, 3, 2, 1]) {
        await page.key(...digits('0000'));
        await page.until(MESSAGE + ' === "Sai PIN · còn ' + left + ' lần"');
    }
    await page.key(...digits('0000'));
    await page.until('/^Sai quá nhiều lần. Thử lại sau (60|59) giây.$/.test(' + MESSAGE + ')');
});

test('launcher: a PIN answer that comes after BACK still shows on the list', { skip }, async (t) => {
    const l = await openLauncher(t);
    if (!l) return;
    const { page, parentPin } = l;
    await page.evaluate('var send = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.send = function (b) { var x = this; if (/newPin/.test(b)) setTimeout(function () { send.call(x, b); }, 400); else send.call(x, b); }; 0');
    await page.key(KEY.DOWN, KEY.DOWN, KEY.DOWN, KEY.DOWN, KEY.ENTER, ...digits('12341234'), KEY.ESC);
    assert.strictEqual(await page.evaluate(ROWS + '[3]'), 'Parent PIN: not set', 'not answered yet');
    await page.until(ROWS + '[3] === "Parent PIN: change" && ' + NOTE + ' === "PIN saved."');

    // Refused, because it was changed in YouTube meanwhile: the PIN is asked for.
    assert.strictEqual(parentPin.set('5555'), true);
    await page.key(KEY.ENTER, ...digits('77777777'), KEY.ESC);
    await page.until('/^The modules are protected/.test(' + PAD + ')');
    assert.strictEqual(parentPin.verify('5555').ok, true);
});

test('launcher: window mode asks for the PIN only where the launcher is not known, also before it has the settings', { skip }, async (t) => {
    const l = await openLauncher(t);
    if (!l) return;
    const { page, store } = l;
    const SCREEN = '(document.querySelector(".screen:not(.hidden)") || {}).id';
    // Who sets the PIN here is known from then on.
    await page.key(KEY.DOWN, KEY.DOWN, KEY.DOWN, KEY.DOWN, KEY.ENTER, ...digits('12341234'));
    await page.until(NOTE + ' === "PIN saved."');
    // The launcher still thinks it is debug mode.
    store.set({ launch: 'window' });
    await page.evaluate('var loads = []; var send = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.send = function (b) { this.addEventListener("load", function () { loads.push(this.status); }); send.call(this, b); }; 0');
    await page.key(KEY.ESC, KEY.ENTER);
    await new Promise((r) => setTimeout(r, 500));
    assert.deepStrictEqual(await page.evaluate('[' + SCREEN + ', loads.indexOf(403)]'), ['loading', -1]);

    // Without its key (YouTube's "Reset app") it is not.
    await page.evaluate('localStorage.clear(); window.beforeReload = true; location.reload(); 0');
    await page.until('!window.beforeReload && document.readyState === "complete" && /^There is a parent PIN/.test(' + PAD + ')');
});
