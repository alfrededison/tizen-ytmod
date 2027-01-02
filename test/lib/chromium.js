'use strict';

// Runs the YT Mod injector, and the real builds of the built-in modules,
// against a real Chromium over DevTools. For the *-chromium tests, which are
// skipped when no Chromium/Chrome is found (set CHROMIUM_PATH).

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { startFakeSdbd } = require('@tizen-toolbox/sdb-core/fake-sdbd');
const storeLib = require('../../service/lib/store');
const cdp = require('../../service/lib/cdp');
const { createModStates, createParentPin } = require('../../service/lib/modstate');
const { createInjector } = require('../../service/lib/injector');
const { buildModule } = require('../../scripts/lib/build-module');
const { core: screenTimeCore } = require('../../modules/screentime/src/core.js');
const { base } = require('../../modules/shared/base.js');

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
// url: the page to start with. flags: more of Chrome's.
function launchChrome(t, url = 'about:blank', flags = []) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-'));
    const chrome = spawn(CHROME, [
        '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
        '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        '--lang=en-US', '--autoplay-policy=no-user-gesture-required',
        '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
        `--user-data-dir=${profile}`, ...flags, url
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
// opts.modules: { <id>: saved state or null } injects the real builds of those
// built-in modules with that state; opts.clock: { scale, base } runs them fast.
// opts.syncMs: how often the states are fetched, 100 ms unless given.
// opts.prepare({ modStates, parentPin }) runs before the injector starts.
// Resolves { inj, port, modStates, parentPin }, or null when Chrome could not start.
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
    const modStates = createModStates(null);
    const parentPin = createParentPin(modStates, null);
    for (const id of Object.keys(opts.modules || {})) {
        const built = buildModule(path.join(__dirname, '../..'), id);
        fs.writeFileSync(path.join(bundledDir, id + '.js'), built.code);
        fs.writeFileSync(path.join(bundledDir, id + '.meta.json'), JSON.stringify({ version: built.version }));
        if (opts.modules[id]) modStates[id].save(JSON.stringify(opts.modules[id]));
    }
    if (opts.prepare) opts.prepare({ modStates, parentPin });
    const inj = createInjector({
        tv: { uiAppId: () => 'TboxYtMod1.YouTube', platformVersion: () => '6.5', waitUntilClosed: () => Promise.resolve(true), launch: () => Promise.resolve() },
        store: storeLib.createStore(null),
        modStates,
        parentPin,
        moduleClock: opts.clock || null,
        syncMs: opts.syncMs || 100,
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
    return { inj, port, modStates, parentPin };
}

// The launcher as it is on the TV, a local file, but talking to this port.
function launcherUrl(apiPort) {
    const ui = path.join(__dirname, '../../ui');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-'));
    for (const f of fs.readdirSync(ui)) fs.copyFileSync(path.join(ui, f), path.join(dir, f));
    const app = fs.readFileSync(path.join(ui, 'app.js'), 'utf8');
    if (!app.includes('http://127.0.0.1:8094')) throw new Error('The address of the service is not in app.js');
    fs.writeFileSync(path.join(dir, 'app.js'), app.replace('http://127.0.0.1:8094', 'http://127.0.0.1:' + apiPort));
    return 'file://' + path.join(dir, 'index.html');
}

// A second DevTools client on the same page, to look at it and press keys.
async function openPage(t, port) {
    const found = await cdp.findTarget(['127.0.0.1'], port, { timeoutMs: 5000 });
    return connectPage(t, found.wsUrl);
}

async function connectPage(t, wsUrl) {
    const client = new cdp.CdpClient(wsUrl);
    await client.connect();
    t.after(() => client.close());
    const evaluate = async (expression) => {
        const r = await client.send('Runtime.evaluate', { expression, returnByValue: true });
        if (r.exceptionDetails) throw new Error(expression + ' threw: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
        return r.result.value;
    };
    return {
        client,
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
        // A key held down: pressed again and again, then let go. repeat: whether
        // the browser says so.
        async hold(code, times, everyMs, repeat = true) {
            for (let i = 0; i < times; i++) {
                await client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, autoRepeat: repeat && i > 0 });
                await new Promise((r) => setTimeout(r, everyMs));
            }
            await client.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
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

// A parent PIN as it is saved.
function savedPin(pin = '1234') {
    const salt = 'abcdef0123456789';
    return { scheme: 1, salt, hash: base.hashPin(pin, salt) };
}

function screenTimeState(config, extra) {
    return Object.assign({
        v: 1, savedAt: noon(), day: screenTimeCore.dayKey(noon()),
        pin: savedPin(),
        config: Object.assign({ daily: 0, grace: 0, breakEvery: 0, breakLen: 5 }, config)
    }, extra);
}

const KEY = { ENTER: 13, ESC: 27, LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, A: 65, YELLOW: 405, d: (n) => 48 + n };

module.exports = { CHROME, launchChrome, launcherUrl, WATCH_PAGE, startSite, runWith, openPage, connectPage, noon, savedPin, screenTimeState, KEY };
