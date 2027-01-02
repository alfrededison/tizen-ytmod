'use strict';

// Window mode: the launcher itself in a real Chromium, against the real local
// API, with YouTube in a window it opens.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const storeLib = require('../service/lib/store');
const { createModStates, createParentPin } = require('../service/lib/modstate');
const { createInjector } = require('../service/lib/injector');
const { createServer } = require('../service/lib/server');
const { buildModule } = require('../scripts/lib/build-module');
const { CHROME, launchChrome, launcherUrl, startSite, connectPage, screenTimeState, KEY } = require('./lib/chromium');

const skip = !CHROME && 'no Chromium found';
const TITLE = 'document.querySelector(".ytmod-st-title") && document.querySelector(".ytmod-st-title").textContent';
const FOCUS = 'document.querySelector(".ytmod-st-focus") && document.querySelector(".ytmod-st-focus").firstChild.textContent';

// On a TV the app's file:// pages may read and write any site, as here
// without web security and with every page in one process.
const TV_FLAGS = ['--disable-web-security', '--disable-popup-blocking', '--disable-site-isolation-trials'];
// Records what the page sees when its own first script runs.
const TV_PAGE = '<!doctype html><html><head><script>window.first={href:location.href,screenTime:!!window.__ytmodScreenTime};</script></head><body><div id="app">app</div><script>' +
    'window.pageKeys=[];document.addEventListener("keydown",function(e){window.pageKeys.push(e.keyCode)});</script></body></html>';

const SCREEN = '(document.querySelector(".screen:not(.hidden)") || {}).id';

const PIN = [1, 2, 3, 4].map(KEY.d);

async function saved(condition) {
    const end = Date.now() + 4000;
    while (!condition()) {
        if (Date.now() > end) throw new Error('Never saved: ' + condition);
        await new Promise((r) => setTimeout(r, 50));
    }
}

// Starts the launcher in window mode against `site`. Resolves
// { ui, inj, modStates, parentPin, windows(), youtube() }, or null when Chrome
// could not start. There is a PIN, which the launcher has to ask for once.
// code: { <id>: code in place of that built-in module's }
async function runLauncher(t, site, code = {}) {
    const store = storeLib.createStore(null);
    store.set({ launch: 'window' });
    const modStates = createModStates(null);
    modStates.screentime.save(JSON.stringify(screenTimeState({ daily: 0 })));
    const parentPin = createParentPin(modStates, null);
    const bundledDir = fs.mkdtempSync(path.join(os.tmpdir(), 'us-'));
    fs.writeFileSync(path.join(bundledDir, 'tizentube.js'), 'window.ttBody = !!document.body;');
    fs.writeFileSync(path.join(bundledDir, 'meta.json'), JSON.stringify({ version: 'test' }));
    for (const id of ['screentime', 'math-tube']) {
        const built = buildModule(path.join(__dirname, '..'), id);
        fs.writeFileSync(path.join(bundledDir, id + '.js'), code[id] || built.code);
        fs.writeFileSync(path.join(bundledDir, id + '.meta.json'), JSON.stringify({ version: built.version }));
    }
    const devApi = http.createServer((req, res) => res.end(JSON.stringify({ device: { developerMode: '0', ip: '127.0.0.1' } })));
    await new Promise((r) => devApi.listen(0, '127.0.0.1', r));
    const tv = { uiAppId: () => 'TboxYtMod1.YouTube', platformVersion: () => '6.5' };
    const inj = createInjector({ tv, store, modStates, parentPin, bundledDir, devInfo: { url: `http://127.0.0.1:${devApi.address().port}/` }, youtubeUrl: site.origin + '/tv', quiet: true });
    const api = createServer({ port: 0, injector: inj, store, parentPin, tv, bundledDir });
    const apiPort = await new Promise((r) => api.listen('127.0.0.1', r));

    const chrome = await launchChrome(t, 'about:blank', TV_FLAGS);
    // After Chrome, which keeps connections open.
    t.after(async () => {
        api.server.closeAllConnections();
        await new Promise((r) => api.close(r));
        await new Promise((r) => devApi.close(r));
        await site.close();
    });
    if (!chrome.port) {
        t.diagnostic('Chrome did not start: ' + chrome.output);
        t.skip('Chrome could not be started here');
        return null;
    }
    const targets = async () => (await (await fetch(`http://127.0.0.1:${chrome.port}/json/list`)).json()).filter((p) => p.type === 'page');
    const [blank] = await targets();
    const ui = await connectPage(t, blank.webSocketDebuggerUrl);
    await ui.client.send('Page.enable');
    await ui.client.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.exits=0;window.tizen={application:{getCurrentApplication:function(){return{appInfo:{packageId:"p"},exit:function(){window.exits++}}}}};' });
    await ui.client.send('Page.navigate', { url: launcherUrl(apiPort) });
    await ui.until('location.protocol === "file:" && document.readyState === "complete"');
    await ui.until(`${SCREEN} === "pin"`);
    await ui.key(...PIN);
    const windows = async () => (await targets()).filter((p) => p.id !== blank.id);
    return {
        ui, inj, modStates, parentPin, windows,
        // Connects to the only YouTube window, once it is one other than `not`.
        async youtube(not) {
            const end = Date.now() + 10000;
            for (;;) {
                const open = await windows();
                if (open.length === 1 && open[0].id !== not) return Object.assign(await connectPage(t, open[0].webSocketDebuggerUrl), { id: open[0].id });
                if (Date.now() > end) throw new Error('No YouTube window: ' + JSON.stringify(open.map((p) => p.url)) + '\n' + inj.state.log.map((l) => l.msg).join('\n'));
                await new Promise((r) => setTimeout(r, 50));
            }
        }
    };
}

test('window mode: YouTube opens in the app\'s own window with the modules in it, again after it reloads itself', { skip }, async (t) => {
    const site = await startSite(TV_PAGE);
    const run = await runLauncher(t, site);
    if (!run) return;
    const { ui, inj, modStates, parentPin } = run;
    let page = await run.youtube();
    await page.until('window.__ytmodState && window.__ytmodState.status === "ok"');
    assert.deepStrictEqual(await page.evaluate('window.first'), { href: site.origin + '/tv', screenTime: true }, 'before any script of the page');
    assert.strictEqual(await page.evaluate('window.ttBody'), true, 'TizenTube waits for <body>');
    await ui.until('document.querySelectorAll(".screen:not(.hidden)").length === 0');

    const reported = Date.now() + 4000;
    while (inj.state.phase !== 'running' && Date.now() < reported) await new Promise((r) => setTimeout(r, 50));
    // From here on the launcher gets no regular ticks, like behind another
    // window on an engine that slows hidden pages down.
    await ui.evaluate('for (var i = 1; i < 10000; i++) clearInterval(i)');

    // Screen Time takes its keys before the page, and what it saves reaches the service.
    await page.key(KEY.A, KEY.YELLOW);
    await page.until(TITLE);
    await page.key(KEY.ENTER, ...PIN);
    assert.deepStrictEqual(await page.evaluate('window.pageKeys'), [KEY.A], 'the page got only the key before');
    const launchId = await page.evaluate('window.__ytmodHost.launchId');
    // A new limit is at the service at once, not at the launcher's next look.
    while (!/daily|Daily/.test(await page.until(FOCUS))) await page.key(KEY.DOWN);
    await page.key(KEY.RIGHT);
    await saved(() => modStates.screentime.get().config.daily > 0);
    // The same for Math Tube, the second in the list.
    const every = () => (modStates['math-tube'].get() || { config: {} }).config.every;
    const before = every();
    await page.key(KEY.ESC, KEY.YELLOW, KEY.DOWN, KEY.ENTER, ...PIN, KEY.RIGHT);
    await saved(() => every() !== before && every() !== undefined);
    await page.key(KEY.ESC);
    assert.strictEqual(parentPin.verify('1234').ok, true);
    assert.strictEqual(inj.state.phase, 'running');
    assert.strictEqual(inj.state.injections, 1);

    // YouTube loads itself again: straight from the site, so without our scripts.
    await page.evaluate('setTimeout(function(){location.href="/tv?after=signin#/home"},0)');
    page = await run.youtube(page.id);
    await page.until('window.__ytmodState && window.__ytmodState.status === "ok"');
    assert.deepStrictEqual(await page.evaluate('window.first'), { href: site.origin + '/tv?after=signin#/home', screenTime: true });
    assert.strictEqual(await page.evaluate('window.__ytmodHost.launchId'), launchId, 'the same session goes on');
    assert.strictEqual(await page.evaluate('window.__ytmodMathHost.seed.config.every'), every(), 'from the state saved last');

    assert.strictEqual(await ui.evaluate('window.exits'), 0);
    await page.evaluate('setTimeout(function(){window.close()},0)');
    await ui.until('window.exits > 0');
});

for (const id of ['screentime', 'math-tube']) {
    test(`window mode: YouTube is not shown without ${id} when that fails in the window`, { skip }, async (t) => {
        const site = await startSite(TV_PAGE);
        const run = await runLauncher(t, site, { [id]: 'throw new Error("no such thing here");' });
        if (!run) return;
        await run.ui.until(`${SCREEN} === "status"`);
        assert.ok(run.inj.state.log.some((l) => l.msg.includes(`${id} failed: Error: no such thing here`) && l.msg.includes('Own window: ')), JSON.stringify(run.inj.state.log));
        assert.match(await run.ui.evaluate('document.getElementById("statusError").textContent'), /Developer Mode must be ON/, 'debug mode was tried');
        assert.strictEqual((await run.windows()).length, 0);
    });
}

test('window mode: a page that keeps leaving is given up, and the launcher tries debug mode', { skip }, async (t) => {
    const site = await startSite('<!doctype html><html><head></head><body><script>setTimeout(function(){if(window.__ytmodToken)location.href="/tv?again"},50)</script></body></html>');
    const run = await runLauncher(t, site);
    if (!run) return;
    await run.ui.until(`${SCREEN} === "status"`, 20000);
    const log = run.inj.state.log.map((l) => l.msg).join('\n');
    assert.match(log, /Own window: YouTube keeps reloading itself/);
    assert.match(await run.ui.evaluate('document.getElementById("statusError").textContent'), /Developer Mode must be ON/);
    assert.strictEqual((await run.windows()).length, 0, 'no window without our scripts is left behind');
});
