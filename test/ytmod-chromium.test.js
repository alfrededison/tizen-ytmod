'use strict';

// Runs the YT Mod injector against a real Chromium over DevTools, with a page
// whose <body> arrives late — the situation that broke TizenTube on the TV
// ("Failed to execute 'observe' on 'MutationObserver': parameter 1 is not of
// type 'Node'"). Also runs the built Screen Time module in a real page: that it
// stops the video, keeps keys away from the page and opens again with the PIN
// cannot be shown with a fake DevTools.
// Skipped when no Chromium/Chrome is found (set CHROMIUM_PATH).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { startFakeSdbd } = require('@tizen-toolbox/sdb-core/fake-sdbd');
const storeLib = require('../service/lib/store');
const cdp = require('../service/lib/cdp');
const { createModState } = require('../service/lib/modstate');
const { createInjector } = require('../service/lib/injector');
const { buildModule } = require('../scripts/lib/build-module');
const { core: screenTimeCore } = require('../modules/screentime/src/core.js');

const CANDIDATES = [
    process.env.CHROMIUM_PATH,
    '/opt/pw-browsers/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'
].filter(Boolean);
const CHROME = CANDIDATES.find((p) => fs.existsSync(p));

// Starts Chrome with a DevTools port chosen by Chrome itself and resolves
// with that port once Chrome prints "DevTools listening on ws://...". Resolves
// null (with Chrome's output) if it can't start, so the test is skipped
// instead of failing on a CI runner where Chrome won't launch.
function launchChrome(t) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-'));
    const chrome = spawn(CHROME, [
        '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
        '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        '--lang=en-US', '--autoplay-policy=no-user-gesture-required',
        '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
        `--user-data-dir=${profile}`, 'about:blank'
    ], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
    // Chrome's helper processes inherit the stderr pipe. Killing only the
    // browser can leave one of them holding it for minutes, and this process
    // waiting for it: kill the whole group and let go of the pipe.
    t.after(() => {
        try { process.kill(-chrome.pid, 'SIGKILL'); } catch (e) { chrome.kill('SIGKILL'); }
        chrome.stderr.destroy();
    });
    return new Promise((resolve) => {
        let err = '';
        const done = (port) => { clearTimeout(timer); resolve({ port, output: err.slice(-2000) }); };
        const timer = setTimeout(() => done(null), 30000);
        chrome.stderr.on('data', (c) => {
            err += c;
            const m = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(err);
            if (m) done(Number(m[1]));
        });
        chrome.on('error', (e) => { err += String(e); done(null); });
        chrome.on('exit', (code) => { err += `\n(exited with ${code})`; done(null); });
    });
}

// /tv: slow scripts in <head> and at the end of <body>, so the first execution
// context exists well before <body> is parsed and the document is still
// loading when the userscript runs (like YouTube TV with its big bundles).
// window._yttv is a minimal stand-in for YouTube TV's service registry, which
// TizenTube's picture-in-picture module looks up once the page has loaded.
const SLOW_PAGE = '<!doctype html><html><head><script>window._yttv={app:{mappings:{},get:function(){return{start:function(){},stop:function(){}};}}};</script><script src="/slow.js"></script></head><body><div id="app">app</div><script src="/slow.js?end"></script></body></html>';

// A page that plays a video (a canvas stream: no media file needed) and
// records every key that reaches it, like YouTube's own key handler would.
const WATCH_PAGE = '<!doctype html><html><head></head><body><canvas id="c" width="320" height="180"></canvas><video id="v" muted autoplay playsinline></video><script>' +
    'var c=document.getElementById("c"),x=c.getContext("2d"),n=0;setInterval(function(){x.fillStyle="hsl("+(n++%360)+",80%,50%)";x.fillRect(0,0,320,180)},50);' +
    'var v=document.getElementById("v");v.srcObject=c.captureStream(20);v.play();' +
    'window.pageKeys=[];document.addEventListener("keydown",function(e){window.pageKeys.push(e.keyCode)});document.addEventListener("keyup",function(e){window.pageKeys.push(-e.keyCode)});' +
    '</script></body></html>';

function startSite(html) {
    const server = http.createServer((req, res) => {
        if (req.url.startsWith('/slow.js')) {
            return setTimeout(() => { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end('window.slowLoaded = true;'); }, 700);
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(html || SLOW_PAGE);
    });
    return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((c) => server.close(c)) })));
}

function startDevApi() {
    const server = http.createServer((req, res) => res.end(JSON.stringify({ device: { developerMode: '1', developerIP: '127.0.0.1', ip: '127.0.0.1' } })));
    return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise((c) => server.close(c)) })));
}

// opts.html: the page to serve instead of the slow one.
// opts.screenTime: { state, scale, base } injects the real Screen Time build
// with that saved state and a fast clock.
// Resolves { inj, port, modState }, or null when Chrome could not start.
async function runWith(t, scriptCode, opts = {}) {
    const launched = await launchChrome(t);
    if (!launched.port) {
        t.diagnostic('Chrome did not start: ' + launched.output);
        t.skip('Chrome could not be started here');
        return null;
    }
    const port = launched.port;
    const site = await startSite(opts.html);
    const devApi = await startDevApi();
    const sdbd = await startFakeSdbd([[/^0 debug /, `launched with debug port: ${port}\n`]], { keepOpen: true });
    const bundledDir = fs.mkdtempSync(path.join(os.tmpdir(), 'us-'));
    fs.writeFileSync(path.join(bundledDir, 'tizentube.js'), scriptCode);
    fs.writeFileSync(path.join(bundledDir, 'meta.json'), JSON.stringify({ version: 'test' }));
    const modState = createModState(null);
    if (opts.screenTime) {
        const built = buildModule(path.join(__dirname, '..'), 'screentime');
        fs.writeFileSync(path.join(bundledDir, 'screentime.js'), built.code);
        fs.writeFileSync(path.join(bundledDir, 'screentime.meta.json'), JSON.stringify({ version: built.version }));
        modState.save(JSON.stringify(opts.screenTime.state));
    }
    const inj = createInjector({
        tv: { uiAppId: () => 'TboxYtMod1.YouTube', platformVersion: () => '6.5', waitUntilClosed: () => Promise.resolve(true), launch: () => Promise.resolve() },
        store: storeLib.createStore(null),
        modState,
        moduleClock: opts.screenTime ? { scale: opts.screenTime.scale, base: opts.screenTime.base } : null,
        syncMs: 100,
        bundledDir,
        sdb: { port: sdbd.port },
        devInfo: { url: devApi.url },
        youtubeUrl: site.origin + '/tv',
        devtoolsTimeoutMs: 15000,
        quiet: true
    });
    t.after(async () => { inj.reset(); await site.close(); await devApi.close(); await sdbd.close(); });
    await inj.prepare();
    await inj.launchDebug();
    const end = Date.now() + 15000;
    while (Date.now() < end && inj.state.phase !== 'running' && inj.state.phase !== 'error') await new Promise((r) => setTimeout(r, 50));
    return { inj, port, modState };
}

// A second DevTools client on the same page, to look at it and press keys.
async function openPage(t, port) {
    const found = await cdp.findTarget(['127.0.0.1'], port, { timeoutMs: 5000 });
    const client = new cdp.CdpClient(found.wsUrl);
    await client.connect();
    t.after(() => client.close());
    const evaluate = async (expression) => {
        const r = await client.send('Runtime.evaluate', { expression, returnByValue: true });
        if (r.exceptionDetails) throw new Error(expression + ' threw: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
        return r.result.value;
    };
    return {
        evaluate,
        async until(expression, ms = 8000) {
            const end = Date.now() + ms;
            for (;;) {
                const value = await evaluate(expression);
                if (value) return value;
                if (Date.now() > end) throw new Error('Never became true: ' + expression);
                await new Promise((r) => setTimeout(r, 40));
            }
        },
        async key(...codes) {
            for (const code of codes) {
                await client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
                await client.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
            }
        }
    };
}

// Noon today on the module's clock, so a fast clock never crosses midnight.
function noon() {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    return d.getTime();
}

function screenTimeState(config, extra) {
    const salt = 'abcdef0123456789';
    return Object.assign({
        v: 1, savedAt: noon(), day: screenTimeCore.dayKey(noon()),
        pin: { scheme: 1, salt, hash: screenTimeCore.hashPin('1234', salt) },
        config: Object.assign({ daily: 0, grace: 0, breakEvery: 0, breakLen: 5 }, config)
    }, extra);
}

const KEY = { ENTER: 13, ESC: 27, UP: 38, DOWN: 40, A: 65, YELLOW: 405, d: (n) => 48 + n };
const TITLE = 'document.querySelector(".ytmod-st-title") && document.querySelector(".ytmod-st-title").textContent';
const FOCUS = 'document.querySelector(".ytmod-st-focus") && document.querySelector(".ytmod-st-focus").firstChild.textContent';
const MODE = 'window.__ytmodScreenTime && window.__ytmodScreenTime.view().mode';

test('userscript that observes document.body at load runs once <body> exists', { skip: !CHROME && 'no Chromium found' }, async (t) => {
    const run = await runWith(t, '!function(){"use strict";new MutationObserver(function(){}).observe(document.body,{childList:true});window.ttLoaded=document.getElementById("app").textContent}();');
    if (!run) return;
    const inj = run.inj;
    assert.strictEqual(inj.state.phase, 'running', JSON.stringify(inj.state.steps) + '\n' + inj.state.log.map((l) => l.msg).join('\n'));
    assert.strictEqual(inj.state.steps.find((s) => s.key === 'inject').status, 'ok');
});

test('an error thrown by the userscript is reported with its message', { skip: !CHROME && 'no Chromium found' }, async (t) => {
    const run = await runWith(t, '!function(){throw new TypeError("boom from userscript")}();');
    if (!run) return;
    const inj = run.inj;
    assert.strictEqual(inj.state.phase, 'error');
    assert.match(inj.state.error, /Userscript threw: TypeError: boom from userscript/);
});

test('the real bundled TizenTube runs without throwing on a fresh profile (empty localStorage)', { skip: !CHROME && 'no Chromium found' }, async (t) => {
    const real = fs.readFileSync(require.resolve('@foxreis/tizentube/dist/userScript.js'), 'utf8');
    const run = await runWith(t, real);
    if (!run) return;
    const inj = run.inj;
    assert.strictEqual(inj.state.phase, 'running', (inj.state.error || '') + '\n' + inj.state.log.map((l) => l.msg).join('\n'));
    assert.ok(inj.state.log.some((l) => /Compatibility patches: recurring-actions-missing/.test(l.msg)));
});

test('Screen Time: at the limit the video stops and keys stay with the lock screen; the parent PIN gives more time', { skip: !CHROME && 'no Chromium found' }, async (t) => {
    // 20 seconds of today's 30 minutes are left; at 20x that is one second.
    const state = screenTimeState({ daily: 30 }, { usedSec: 30 * 60 - 20 });
    const run = await runWith(t, 'window.ttLoaded = true;', { html: WATCH_PAGE, screenTime: { state, scale: 20, base: noon() } });
    if (!run) return;
    assert.strictEqual(run.inj.state.phase, 'running', run.inj.state.log.map((l) => l.msg).join('\n'));
    const page = await openPage(t, run.port);

    await page.until(MODE + ' === "locked" && document.getElementById("v").paused');
    assert.strictEqual(await page.evaluate(TITLE), 'Time\'s up!');
    assert.strictEqual(await page.evaluate(FOCUS), '+5 minutes');
    assert.strictEqual(await page.evaluate('!!document.querySelector(".ytmod-st-hero svg") && !document.querySelector(".ytmod-st-timer")'), true, 'the buddy heads the lock screen; the countdown card is gone');

    await page.key(KEY.DOWN);
    assert.strictEqual(await page.evaluate(FOCUS), '+15 minutes');
    await page.key(KEY.UP, KEY.ENTER);
    await page.until('!!document.querySelector(".ytmod-st-pin")');
    await page.key(KEY.d(0), KEY.d(0), KEY.d(0), KEY.d(0));
    assert.strictEqual(await page.evaluate('document.querySelector(".ytmod-st-message").textContent'), 'Wrong PIN · 4 tries left');
    assert.strictEqual(await page.evaluate(MODE), 'locked');
    await page.key(KEY.d(1), KEY.d(2), KEY.d(3), KEY.d(4));

    await page.until(MODE + ' === "ok" && !document.querySelector(".ytmod-st-overlay")');
    await page.until('!document.getElementById("v").paused', 4000);
    assert.deepStrictEqual(await page.evaluate('window.pageKeys'), [], 'the page saw none of the keys pressed on the lock screen');
    assert.ok(await page.evaluate('window.ttLoaded'), 'the userscript still ran');

    // Unlocked: keys belong to the page again, except YELLOW.
    await page.key(KEY.A);
    assert.deepStrictEqual(await page.evaluate('window.pageKeys'), [65, -65]);
    await page.key(KEY.YELLOW);
    assert.strictEqual(await page.evaluate(TITLE), 'Parent PIN');
    await page.key(KEY.ESC);
    assert.strictEqual(await page.evaluate('!!document.querySelector(".ytmod-st-overlay")'), false);
    assert.deepStrictEqual(await page.evaluate('window.pageKeys'), [65, -65]);

    // The extension reached the service's copy of the state.
    const end = Date.now() + 3000;
    while (Date.now() < end && !(run.modState.get().extraSec > 0)) await new Promise((r) => setTimeout(r, 50));
    assert.ok(run.modState.get().extraSec >= 299, JSON.stringify(run.modState.get()));
});

test('Screen Time: a card counts the last minute down, then the time the playing video may still take', { skip: !CHROME && 'no Chromium found' }, async (t) => {
    const CAPTION = '(document.querySelector(".ytmod-st-timer .ytmod-st-caption") || {}).textContent';
    const BIG = '(document.querySelector(".ytmod-st-timer .ytmod-st-big") || {}).textContent';
    // 50 seconds of today's 30 minutes are left: 5 s at 10x.
    const state = screenTimeState({ daily: 30, grace: 3 }, { usedSec: 30 * 60 - 50 });
    const run = await runWith(t, '', { html: WATCH_PAGE, screenTime: { state, scale: 10, base: noon() } });
    if (!run) return;
    const page = await openPage(t, run.port);

    await page.until(MODE + ' === "ok" && ' + CAPTION + ' === "Time is nearly up!"');
    assert.match(await page.evaluate(BIG), /^(0:[1-5]\d|\d|10)$/);
    assert.strictEqual(await page.evaluate('!!document.querySelector(".ytmod-st-timer svg")'), true, 'drawn with the buddy');
    // The last ten seconds are plain numbers.
    await page.until('/^\\d$/.test(' + BIG + ')', 10000);

    await page.until(MODE + ' === "grace" && ' + CAPTION + ' === "Time\'s up! Let\'s finish this video"', 10000);
    assert.match(await page.evaluate(BIG), /^[23]:\d\d$/);
    assert.strictEqual(await page.evaluate('document.getElementById("v").paused || !!document.querySelector(".ytmod-st-overlay")'), false, 'the video goes on, nothing covers it');
    assert.strictEqual(await page.evaluate('document.querySelectorAll(".ytmod-st-timer").length'), 1, 'one card, changed in place');
});

// Runs as the userscript: notes every caption the countdown card has shown and
// every full screen that came up, in order.
const RECORDER = 'window.seen=[];new MutationObserver(function(){' +
    'var c=document.querySelector(".ytmod-st-timer .ytmod-st-caption"),o=document.querySelector(".ytmod-st-title");' +
    'var s=o?"["+o.textContent+"]":c?c.textContent:"";if(s&&s!==window.seen[window.seen.length-1])window.seen.push(s)' +
    '}).observe(document.body,{childList:true,subtree:true,characterData:true});';
const CARD = '(document.querySelector(".ytmod-st-timer") || { textContent: "" }).textContent';

test('Screen Time: an eye break and the limit close together are each announced, the first one first', { skip: !CHROME && 'no Chromium found' }, async (t) => {
    const scenes = [
        // The five-minute mark falls into the break's last minute: told after the break.
        [{ usedSec: 30 * 60 - 330, sinceBreakSec: 20 * 60 - 45 }, ['Eye break coming up!', '[Eye break]', 'Almost time to stop!', 'Time is nearly up!', '[Time\'s up!]']],
        // Both in their last minute, the break first.
        [{ usedSec: 30 * 60 - 55, sinceBreakSec: 20 * 60 - 25 }, ['Eye break coming up!', '[Eye break]', 'Time is nearly up!', '[Time\'s up!]']],
        // Both in their last minute, the limit first.
        [{ usedSec: 30 * 60 - 25, sinceBreakSec: 20 * 60 - 55 }, ['Time is nearly up!', '[Time\'s up!]']]
    ];
    for (const [usage, expected] of scenes) {
        const state = screenTimeState({ daily: 30, breakEvery: 20, breakLen: 5 }, Object.assign({ lastActiveAt: noon() }, usage));
        const run = await runWith(t, RECORDER, { html: WATCH_PAGE, screenTime: { state, scale: 50, base: noon() } });
        if (!run) return;
        const page = await openPage(t, run.port);
        await page.until(MODE + ' === "locked"', 25000);
        await page.until('window.seen[window.seen.length-1] === "[Time\'s up!]"');
        assert.deepStrictEqual(await page.evaluate('window.seen'), expected);
    }
});

test('Screen Time: the five-minute card goes when a parent adds time, and by itself even if the clock is set back', { skip: !CHROME && 'no Chromium found' }, async (t) => {
    const FIVE = CARD + ' === "Almost time to stop!5 minutes left"';
    const start = () => ({ html: WATCH_PAGE, screenTime: { state: screenTimeState({ daily: 30 }, { usedSec: 25 * 60 - 4 }), scale: 2, base: noon() } });
    const added = await runWith(t, '', start());
    if (!added) return;
    let page = await openPage(t, added.port);
    await page.until(FIVE);
    await page.key(KEY.YELLOW, KEY.d(1), KEY.d(2), KEY.d(3), KEY.d(4), KEY.DOWN, KEY.DOWN, KEY.DOWN, KEY.DOWN, KEY.DOWN);
    assert.strictEqual(await page.evaluate(FOCUS), 'Add 15 minutes to today');
    await page.key(KEY.ENTER);
    assert.deepStrictEqual(await page.evaluate('[window.__ytmodScreenTime.view().remainingSec > 15 * 60, ' + CARD + ']'), [true, '']);

    const back = await runWith(t, '', start());
    if (!back) return;
    page = await openPage(t, back.port);
    await page.until(FIVE);
    await page.evaluate('var realNow = Date.now; Date.now = function () { return realNow() - 3600000; }; 0');
    await page.until(CARD + ' === ""', 10000);
    assert.strictEqual(await page.evaluate(MODE), 'ok');
});

test('Screen Time: a web engine that cannot move or draw the clock still gets the countdown and the lock screen', { skip: !CHROME && 'no Chromium found' }, async (t) => {
    const broken = {
        'no element.animate': ['delete Element.prototype.animate', true],
        'no SVG': ['document.createElementNS = function () { throw new Error("no SVG") }', false]
    };
    for (const name of Object.keys(broken)) {
        const [code, drawn] = broken[name];
        const state = screenTimeState({ daily: 30 }, { usedSec: 30 * 60 - 40 });
        const run = await runWith(t, '', { html: WATCH_PAGE.replace('<head>', '<head><script>' + code + '</script>'), screenTime: { state, scale: 10, base: noon() } });
        if (!run) return;
        const page = await openPage(t, run.port);
        await page.until('/^Time is nearly up!(0:\\d\\d|\\d+)$/.test(' + CARD + ')');
        assert.strictEqual(await page.evaluate('!!document.querySelector(".ytmod-st-timer svg")'), drawn, name);
        await page.until(MODE + ' === "locked" && document.getElementById("v").paused');
        await page.until(TITLE);
        assert.deepStrictEqual(await page.evaluate('[' + TITLE + ', ' + FOCUS + ', ' + CARD + ', !!document.querySelector(".ytmod-st-hero svg")]'), ['Time\'s up!', '+5 minutes', '', drawn], name);
    }
});

test('Screen Time: a lock that lifts by itself leaves the video paused; an eye break starts it again', { skip: !CHROME && 'no Chromium found' }, async (t) => {
    const PAUSED = 'document.getElementById("v").paused';
    const OVERLAY = '!!document.querySelector(".ytmod-st-overlay")';

    // Today's limit is used up and it is two minutes to midnight: 6 s at 20x.
    const late = new Date();
    late.setHours(23, 58, 0, 0);
    const used = screenTimeState({ daily: 30 }, { usedSec: 30 * 60, savedAt: late.getTime(), seenAt: late.getTime(), day: screenTimeCore.dayKey(late.getTime()) });
    const night = await runWith(t, '', { html: WATCH_PAGE, screenTime: { state: used, scale: 20, base: late.getTime() } });
    if (!night) return;
    let page = await openPage(t, night.port);
    await page.until(MODE + ' === "locked" && ' + PAUSED);
    await page.until(MODE + ' === "ok" && !' + OVERLAY, 15000);
    await new Promise((r) => setTimeout(r, 1200));
    assert.strictEqual(await page.evaluate(PAUSED), true, 'the new day unlocked the screen, but nobody asked for the video');
    assert.strictEqual(await page.evaluate('window.__ytmodScreenTime.view().remainingSec > 29 * 60'), true);

    // 20 seconds before an eye break of 5 minutes: 3 s at 100x.
    const tired = screenTimeState({ breakEvery: 20, breakLen: 5 }, { sinceBreakSec: 20 * 60 - 20, lastActiveAt: noon() });
    const day = await runWith(t, '', { html: WATCH_PAGE, screenTime: { state: tired, scale: 100, base: noon() } });
    if (!day) return;
    page = await openPage(t, day.port);
    await page.until(MODE + ' === "break" && ' + PAUSED);
    assert.strictEqual(await page.evaluate(TITLE), 'Eye break');
    assert.match(await page.evaluate('document.querySelector(".ytmod-st-overlay .ytmod-st-big").textContent'), /^[0-5]:\d\d$/, 'counted down in large type');
    assert.strictEqual(await page.evaluate('!!document.querySelector(".ytmod-st-hero svg")'), true);
    await page.until(MODE + ' === "ok" && !' + OVERLAY + ' && !' + PAUSED, 15000);
});

test('Screen Time: a session started from the settings runs past the daily limit, then locks; ending it goes back', { skip: !CHROME && 'no Chromium found' }, async (t) => {
    // Three of today's 30 minutes are left: 9 s at 20x.
    const state = screenTimeState({ daily: 30 }, { usedSec: 27 * 60 });
    const run = await runWith(t, 'window.ttLoaded = true;', { html: WATCH_PAGE, screenTime: { state, scale: 20, base: noon() } });
    if (!run) return;
    const page = await openPage(t, run.port);
    const PIN = [KEY.d(1), KEY.d(2), KEY.d(3), KEY.d(4)];

    // Nothing is asked at the start.
    await page.until(MODE + ' === "ok" && !document.querySelector(".ytmod-st-overlay") && !document.getElementById("v").paused');
    await page.key(KEY.YELLOW, ...PIN, KEY.DOWN);
    assert.strictEqual(await page.evaluate(FOCUS), 'Viewing session…');
    await page.key(KEY.ENTER);
    assert.strictEqual(await page.evaluate(TITLE), 'Session length');
    assert.strictEqual(await page.evaluate(FOCUS), '15 minutes');
    // Longer than what is left of today: asked once more, and OK alone goes back.
    await page.key(KEY.ENTER);
    assert.strictEqual(await page.evaluate(TITLE), 'Go past the daily limit?');
    await page.key(KEY.ENTER);
    assert.strictEqual(await page.evaluate(TITLE), 'Session length');
    await page.key(KEY.ENTER, KEY.DOWN, KEY.ENTER);
    await page.until(MODE + ' === "ok" && !document.querySelector(".ytmod-st-overlay")');
    const left = await page.evaluate('window.__ytmodScreenTime.view().remainingSec');
    assert.ok(left > 800 && left <= 900, String(left));

    // The session outlives what was left of today, and ends with its own lock.
    await page.until('window.__ytmodScreenTime.view().sessionRemainingSec < 600', 20000);
    assert.strictEqual(await page.evaluate(MODE), 'ok');
    assert.ok(await page.evaluate('window.__ytmodScreenTime.view().dailyRemainingSec > 60'), 'today is not used up by it');
    await page.until(MODE + ' === "locked" && document.getElementById("v").paused', 40000);
    assert.strictEqual(await page.evaluate('document.querySelector(".ytmod-st-sub").textContent'), 'This viewing session is over.');

    // Minutes added to the session are asked about as well.
    await page.key(KEY.ENTER, ...PIN);
    assert.strictEqual(await page.evaluate(TITLE), 'Go past the daily limit?');
    await page.key(KEY.ESC);
    assert.strictEqual(await page.evaluate(MODE), 'locked');
    // Today's limit cannot be raised from the settings meanwhile: it would not unlock.
    await page.key(KEY.YELLOW, ...PIN);
    assert.ok(!(await page.evaluate('document.querySelector(".ytmod-st-overlay").textContent')).includes('Add 15 minutes'));
    await page.key(KEY.ESC);

    await page.key(KEY.DOWN, KEY.DOWN);
    assert.strictEqual(await page.evaluate(FOCUS), 'New session…');
    await page.key(KEY.ENTER, ...PIN, KEY.DOWN, KEY.DOWN, KEY.DOWN, KEY.DOWN, KEY.DOWN);
    assert.strictEqual(await page.evaluate(FOCUS), 'End the session');
    await page.key(KEY.ENTER);
    await page.until(MODE + ' === "ok" && !document.querySelector(".ytmod-st-overlay") && !document.getElementById("v").paused');
    assert.strictEqual(await page.evaluate('window.__ytmodScreenTime.view().sessionRemainingSec'), null);
    assert.deepStrictEqual(await page.evaluate('window.pageKeys'), []);
});
