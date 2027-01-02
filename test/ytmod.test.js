'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { WebSocketServer } = require('ws');
const https = require('https');
const forge = require('node-forge');
const { startFakeSdbd } = require('@tizen-toolbox/sdb-core/fake-sdbd');
const fetchLite = require('@tizen-toolbox/fetch-lite');
const cdp = require('../service/lib/cdp');
const scripts = require('../service/lib/scripts');
const storeLib = require('../service/lib/store');
const modulesLib = require('../service/lib/modules');
const { createModState, createModStates, createParentPin, createLauncherKey } = require('../service/lib/modstate');
const { base: sharedBase } = require('../modules/shared/base.js');
const { createInjector } = require('../service/lib/injector');
const { createServer } = require('../service/lib/server');

const YT = 'https://www.youtube.com';

// ---- fakes -------------------------------------------------------------------

// A DevTools endpoint: /json/list + a WebSocket that answers every command,
// and fires executionContextCreated for YouTube after Page.navigate.
// failKeys: module state keys (window.__ytmodState_<id>) that report an error.
// dirty, mathDirty: what the takeDirty() of Screen Time and of Math Tube
// answers, one entry per call, then null.
function startFakeDevtools({ evaluateThrows = false, failKeys = [], dirty = [], mathDirty = [] } = {}) {
    const calls = [];
    const server = http.createServer((req, res) => {
        if (req.url === '/json/list' || req.url === '/json') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            // Deliberately unreachable host in the URL: the client must rewrite it.
            return res.end(JSON.stringify([
                { type: 'service_worker', webSocketDebuggerUrl: 'ws://inspector.invalid:1/devtools/sw' },
                { type: 'page', url: 'file:///ui/index.html', webSocketDebuggerUrl: 'ws://inspector.invalid:1/devtools/page/1' }
            ]));
        }
        res.writeHead(404);
        res.end();
    });
    const wss = new WebSocketServer({ server });
    wss.on('connection', (ws, req) => {
        calls.push({ method: '(connect)', params: { path: req.url } });
        ws.on('message', (data) => {
            const msg = JSON.parse(String(data));
            calls.push(msg);
            let result = {};
            const poll = msg.method === 'Runtime.evaluate' && /^window\.(__ytmodState\w*)\?/.exec(msg.params.expression);
            if (poll) {
                // Poll for a wrapped script's outcome.
                const failed = poll[1] === '__ytmodState' ? evaluateThrows : failKeys.includes(poll[1]);
                const outcome = failed ? { status: 'error', error: 'TypeError: boom\n    at x (y.js:1:2)' } : { status: 'ok' };
                result = { result: { type: 'string', value: JSON.stringify(outcome) } };
            } else if (msg.method === 'Runtime.evaluate' && /^window\.__ytmod(ScreenTime|MathTube)\?/.test(msg.params.expression)) {
                const next = (/ScreenTime/.test(msg.params.expression) ? dirty : mathDirty).shift();
                result = { result: next === undefined ? { type: 'object', subtype: 'null', value: null } : { type: 'string', value: next } };
            }
            ws.send(JSON.stringify({ id: msg.id, result }));
            if (msg.method === 'Page.navigate') {
                const ev = (ctx) => ws.send(JSON.stringify({ method: 'Runtime.executionContextCreated', params: { context: ctx } }));
                setTimeout(() => {
                    ev({ id: 7, origin: 'https://ads.example', auxData: { isDefault: true } });
                    ev({ id: 8, origin: YT, auxData: { isDefault: false } });
                    ev({ id: 9, origin: YT, auxData: { isDefault: true, frameId: 'main' } });
                }, 20);
            }
        });
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
        port: server.address().port,
        calls,
        closeClients: () => wss.clients.forEach((c) => c.terminate()),
        close: () => new Promise((r) => { wss.clients.forEach((c) => c.terminate()); wss.close(); server.close(r); })
    })));
}

function startFakeDevApi(device) {
    const server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ device }));
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
        url: `http://127.0.0.1:${server.address().port}/api/v2/`,
        close: () => new Promise((r) => server.close(r))
    })));
}

// Builds a .tgz with the given { path: content } files (ustar headers).
function makeTgz(files) {
    const blocks = [];
    for (const [name, content] of Object.entries(files)) {
        const data = Buffer.from(content);
        const h = Buffer.alloc(512);
        h.write(name, 0, 100);
        h.write('0000644\0', 100);
        h.write('0000000\0', 108);
        h.write('0000000\0', 116);
        h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
        h.write('00000000000\0', 136);
        h.write('        ', 148);
        h.write('0', 156);
        h.write('ustar\0', 257);
        h.write('00', 263);
        let sum = 0;
        for (const b of h) sum += b;
        h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
        blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
    }
    blocks.push(Buffer.alloc(1024));
    return zlib.gzipSync(Buffer.concat(blocks));
}

function startFakeRegistry(versions) {
    // versions: { '1.15.1': 'code', ... }; latest = highest
    const names = Object.keys(versions);
    const latest = names.sort(scripts.compareVersions)[names.length - 1];
    const tgzs = {};
    for (const v of names) tgzs[v] = makeTgz({ 'package/package.json': '{}', 'package/dist/userScript.js': versions[v] });
    const hits = [];
    const server = http.createServer((req, res) => {
        hits.push(req.url);
        const base = `http://127.0.0.1:${server.address().port}`;
        const doc = (v) => ({ name: '@foxreis/tizentube', version: v, dist: { tarball: `${base}/tgz/${v}.tgz`, integrity: 'sha512-' + crypto.createHash('sha512').update(tgzs[v]).digest('base64') } });
        let m;
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/@foxreis%2Ftizentube') {
            const vs = {};
            for (const v of names) vs[v] = doc(v);
            vs['2.0.0-beta1'] = doc(latest);
            return res.end(JSON.stringify({ 'dist-tags': { latest }, versions: vs }));
        }
        if ((m = /^\/@foxreis%2Ftizentube\/(latest|[\d.]+)$/.exec(req.url))) {
            const v = m[1] === 'latest' ? latest : m[1];
            if (!tgzs[v]) { res.statusCode = 404; return res.end('{}'); }
            return res.end(JSON.stringify(doc(v)));
        }
        if ((m = /^\/tgz\/([\d.]+)\.tgz$/.exec(req.url))) {
            res.setHeader('Content-Type', 'application/octet-stream');
            return res.end(tgzs[m[1]]);
        }
        res.statusCode = 404;
        res.end('{}');
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        hits,
        close: () => new Promise((r) => server.close(r))
    })));
}

// GitHub's releases API for this repo: one Screen Time release per version
// (plus releases that must be ignored), and the assets themselves.
function startFakeGitHub(versions, { badDigest = false } = {}) {
    const hits = [];
    const sha = (code) => crypto.createHash('sha256').update(code).digest('hex');
    const server = http.createServer((req, res) => {
        hits.push(req.url);
        const base = `http://127.0.0.1:${server.address().port}`;
        let m;
        if (req.url === '/repos/alfrededison/tizen-ytmod/releases?per_page=100') {
            const asset = (v, code) => ({ name: 'screentime.js', browser_download_url: `${base}/dl/${v}`, digest: 'sha256:' + (badDigest ? sha('other') : sha(code)) });
            const releases = [
                { tag_name: 'v1.2.0', assets: [{ name: 'installer-unsigned.wgt', browser_download_url: `${base}/nope` }] },
                { tag_name: 'screentime-v9.9.9', draft: true, assets: [asset('9.9.9', 'draft()')] },
                { tag_name: 'math-tube-v0.1.0', assets: [{ name: 'math-tube.js', browser_download_url: `${base}/dl/math`, digest: 'sha256:' + sha('math()') }] },
                { tag_name: 'screentime-v8.8.8', assets: [{ name: 'notes.txt', browser_download_url: `${base}/nope` }] }
            ].concat(Object.keys(versions).map((v) => ({ tag_name: 'screentime-v' + v, assets: [asset(v, versions[v])] })));
            res.setHeader('Content-Type', 'application/json');
            return res.end(JSON.stringify(releases));
        }
        if (req.url === '/dl/math') return res.end('math()');
        if ((m = /^\/dl\/([\d.]+)$/.exec(req.url)) && versions[m[1]]) return res.end(versions[m[1]]);
        res.statusCode = 404;
        res.end('{}');
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        hits,
        close: () => new Promise((r) => server.close(r))
    })));
}

// A web server with custom module files: { '/a.js': 'code' }.
function startFakeSite(files) {
    const server = http.createServer((req, res) => {
        if (files[req.url] === undefined) { res.statusCode = 404; return res.end('not found'); }
        res.end(files[req.url]);
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        files,
        close: () => new Promise((r) => server.close(r))
    })));
}

// The same over HTTPS with a certificate nobody signed. `redirects` maps a
// path to the address it redirects to.
function startSelfSignedSite(files, redirects = {}) {
    const keys = forge.pki.rsa.generateKeyPair(2048);
    const cert = forge.pki.createCertificate();
    cert.publicKey = keys.publicKey;
    cert.serialNumber = '01';
    cert.validity.notBefore = new Date(Date.now() - 86400000);
    cert.validity.notAfter = new Date(Date.now() + 86400000);
    const name = [{ name: 'commonName', value: 'localhost' }];
    cert.setSubject(name);
    cert.setIssuer(name);
    cert.setExtensions([{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }] }]);
    cert.sign(keys.privateKey, forge.md.sha256.create());
    const pem = forge.pki.certificateToPem(cert);
    const hits = [];
    const server = https.createServer({ key: forge.pki.privateKeyToPem(keys.privateKey), cert: pem }, (req, res) => {
        hits.push(req.url);
        if (redirects[req.url]) { res.writeHead(302, { Location: redirects[req.url] }); return res.end(); }
        if (files[req.url] === undefined) { res.statusCode = 404; return res.end('not found'); }
        res.end(files[req.url]);
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
        url: `https://localhost:${server.address().port}`,
        pem,
        hits,
        close: () => new Promise((r) => { server.close(r); server.closeAllConnections && server.closeAllConnections(); })
    })));
}

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'ytmod-')); }

const DEFAULT_MODULES = { screentime: { source: 'bundled', version: 'latest' }, 'math-tube': { source: 'bundled', version: 'latest' }, custom: [] };

function addModule(bundledDir, id, version, code) {
    fs.writeFileSync(path.join(bundledDir, id + '.js'), code);
    fs.writeFileSync(path.join(bundledDir, id + '.meta.json'), JSON.stringify({ version }));
    return bundledDir;
}

const addScreenTime = (bundledDir, version, code) => addModule(bundledDir, 'screentime', version, code);

// A Screen Time state with the parent PIN set.
function stateWithPin(pin, extra = {}) {
    const salt = 'abcdef0123456789';
    return Object.assign({ v: 1, savedAt: 1000, pin: { scheme: 1, salt, hash: sharedBase.hashPin(pin, salt) } }, extra);
}

function makeBundledDir(version = '9.9.9', code = 'window.__tt = "bundled"; /* ' + 'x'.repeat(2000) + ' */') {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'tizentube.js'), code);
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ version }));
    return dir;
}

const fakeTv = (launched = []) => ({
    uiAppId: () => 'TboxYtMod1.YouTube',
    packageId: () => 'TboxYtMod1',
    platformVersion: () => '6.5',
    waitUntilClosed: () => Promise.resolve(true),
    launch: (id) => { launched.push(id); return Promise.resolve(); }
});

function waitFor(fn, ms = 5000) {
    const end = Date.now() + ms;
    return new Promise((resolve, reject) => {
        (function poll() {
            let v;
            try { v = fn(); } catch (e) { /* retry */ }
            if (v) return resolve(v);
            if (Date.now() > end) return reject(new Error('waitFor timed out'));
            setTimeout(poll, 20);
        })();
    });
}

function withEnv(t, vars) {
    const old = {};
    for (const k of Object.keys(vars)) { old[k] = process.env[k]; process.env[k] = vars[k]; }
    t.after(() => { for (const k of Object.keys(vars)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } });
}

// ---- cdp ---------------------------------------------------------------------

test('findTarget picks the page target and rewrites its WebSocket host', async (t) => {
    const dt = await startFakeDevtools();
    t.after(() => dt.close());
    const found = await cdp.findTarget(['10.255.255.1', '127.0.0.1'].reverse(), dt.port, { timeoutMs: 3000 });
    assert.strictEqual(found.host, '127.0.0.1');
    assert.strictEqual(found.wsUrl, `ws://127.0.0.1:${dt.port}/devtools/page/1`);
});

test('findTarget gives a clear error when nothing answers', async () => {
    await assert.rejects(cdp.findTarget(['127.0.0.1'], 1, { timeoutMs: 300, intervalMs: 50 }), { code: 'ENOTARGET' });
});

test('CdpClient sends commands and receives events', async (t) => {
    const dt = await startFakeDevtools();
    t.after(() => dt.close());
    const c = new cdp.CdpClient(`ws://127.0.0.1:${dt.port}/devtools/page/1`);
    await c.connect();
    const created = [];
    c.on('Runtime.executionContextCreated', (p) => created.push(p.context.id));
    await c.send('Page.navigate', { url: YT + '/tv' });
    await waitFor(() => created.length === 3);
    assert.deepStrictEqual(created, [7, 8, 9]);
    c.close();
});

// ---- scripts -----------------------------------------------------------------

test('tar extraction finds dist/userScript.js', () => {
    const tgz = makeTgz({ 'package/package.json': '{}', 'package/dist/userScript.js': 'hello()' });
    assert.strictEqual(scripts.extractFromTgz(tgz, 'package/dist/userScript.js').toString(), 'hello()');
    assert.strictEqual(scripts.extractFromTgz(tgz, 'package/missing.js'), null);
});

test('npm source downloads, verifies and caches; offline falls back to cache then bundled', async (t) => {
    const reg = await startFakeRegistry({ '1.15.1': 'v1151()', '1.15.2': 'v1152()' });
    t.after(() => reg.close());
    withEnv(t, { TBOX_NPM_REGISTRY: reg.url });
    const cacheDir = path.join(tmpDir(), 'userscripts');
    const ctx = { bundledDir: makeBundledDir('1.0.0'), cacheDir };

    const latest = await scripts.resolveScript({ source: 'npm', version: 'latest' }, ctx);
    assert.strictEqual(latest.code, 'v1152()');
    assert.strictEqual(latest.from, 'npm');
    const pinned = await scripts.resolveScript({ source: 'npm', version: '1.15.1' }, ctx);
    assert.strictEqual(pinned.code, 'v1151()');
    const again = await scripts.resolveScript({ source: 'npm', version: '1.15.1' }, ctx);
    assert.strictEqual(again.from, 'cache');

    const list = await scripts.listVersions();
    assert.deepStrictEqual(list, { latest: '1.15.2', versions: ['1.15.2', '1.15.1'] });

    process.env.TBOX_NPM_REGISTRY = 'http://127.0.0.1:1';
    const offlineLatest = await scripts.resolveScript({ source: 'npm', version: 'latest' }, ctx);
    assert.strictEqual(offlineLatest.code, 'v1152()');
    assert.match(offlineLatest.warning, /cached 1\.15\.2/);
    const offlineUnknown = await scripts.resolveScript({ source: 'npm', version: '1.0.5' }, ctx);
    assert.strictEqual(offlineUnknown.from, 'bundled');
    assert.match(offlineUnknown.warning, /bundled 1\.0\.0/);
});

test('settings store sanitizes and persists; Screen Time is on by default', () => {
    const dir = tmpDir();
    const s = storeLib.createStore(dir);
    assert.deepStrictEqual(s.get(), { source: 'bundled', version: 'latest', launch: 'debug', modules: DEFAULT_MODULES });
    s.set({ source: 'npm', version: '1.15.1', evil: '$(x)' });
    assert.deepStrictEqual(storeLib.createStore(dir).get(), { source: 'npm', version: '1.15.1', launch: 'debug', modules: DEFAULT_MODULES });
    assert.deepStrictEqual(s.set({ source: 'url', version: '../../x' }), { source: 'bundled', version: 'latest', launch: 'debug', modules: DEFAULT_MODULES });
});

test('settings store: modules are sanitized and saved apart from the TizenTube source', () => {
    const dir = tmpDir();
    const s = storeLib.createStore(dir);
    s.set({ source: 'npm', version: '1.15.1' });
    const saved = s.set({
        modules: {
            screentime: { source: 'github', version: '0.2.0' },
            custom: [{ url: 'https://a.example/x.js' }, { url: 'http://insecure.example/x.js' }, { url: 'https://a.example/x.js' },
                { url: 'javascript:alert(1)' }, { url: 'https://b.example/y.js', enabled: false }, null]
        }
    });
    assert.strictEqual(saved.source, 'npm', 'saving modules leaves the TizenTube source alone');
    assert.deepStrictEqual(saved.modules.screentime, { source: 'github', version: '0.2.0' });
    assert.deepStrictEqual(saved.modules.custom.map((c) => [c.url, c.enabled]), [['https://a.example/x.js', true], ['https://b.example/y.js', false]]);
    assert.match(saved.modules.custom[0].id, /^m[0-9a-f]{10}$/);

    assert.deepStrictEqual(s.set({ source: 'bundled', version: 'latest' }).modules, saved.modules, 'and the other way round');
    assert.deepStrictEqual(storeLib.createStore(dir).get(), s.get());
    assert.deepStrictEqual(s.set({ modules: { screentime: { source: 'nonsense', version: '../x' } } }).modules, DEFAULT_MODULES);

    const many = [];
    for (let i = 0; i < 15; i++) many.push({ url: `https://a.example/${i}.js` });
    assert.strictEqual(s.set({ modules: { custom: many } }).modules.custom.length, modulesLib.MAX_CUSTOM);
});

// ---- modules -------------------------------------------------------------------

test('Screen Time source: off, bundled, GitHub latest and pinned, cache, and fallbacks that never end at "off"', async (t) => {
    const gh = await startFakeGitHub({ '0.1.0': 'st010()', '0.2.0': 'st020()', '0.10.0': 'st0100()' });
    t.after(() => gh.close());
    withEnv(t, { TBOX_GITHUB_API: gh.url });
    const cacheDir = path.join(tmpDir(), 'userscripts');
    const ctx = { bundledDir: addScreenTime(makeBundledDir(), '0.1.0', 'bundled()'), cacheDir };

    assert.strictEqual(await modulesLib.resolveBuiltIn('screentime', { source: 'off', version: 'latest' }, ctx), null);
    const bundled = await modulesLib.resolveBuiltIn('screentime', { source: 'bundled', version: 'latest' }, ctx);
    assert.deepStrictEqual([bundled.id, bundled.code, bundled.label, bundled.warning], ['screentime', 'bundled()', 'Screen Time 0.1.0 (bundled)', null]);
    assert.strictEqual(gh.hits.length, 0, 'neither asks GitHub');

    assert.deepStrictEqual(await modulesLib.listVersions('screentime'), { latest: '0.10.0', versions: ['0.10.0', '0.2.0', '0.1.0'] });
    const latest = await modulesLib.resolveBuiltIn('screentime', { source: 'github', version: 'latest' }, ctx);
    assert.deepStrictEqual([latest.code, latest.from, latest.version], ['st0100()', 'github', '0.10.0']);
    const pinned = await modulesLib.resolveBuiltIn('screentime', { source: 'github', version: '0.2.0' }, ctx);
    assert.strictEqual(pinned.code, 'st020()');

    // The other module's releases are its own.
    assert.deepStrictEqual((await modulesLib.listVersions('math-tube')).versions, ['0.1.0']);
    const math = await modulesLib.resolveBuiltIn('math-tube', { source: 'github', version: 'latest' }, ctx);
    assert.deepStrictEqual([math.id, math.code, math.label], ['math-tube', 'math()', 'Math Tube 0.1.0 (GitHub)']);

    const before = gh.hits.length;
    const again = await modulesLib.resolveBuiltIn('screentime', { source: 'github', version: '0.2.0' }, ctx);
    assert.deepStrictEqual([again.code, again.from], ['st020()', 'cache']);
    assert.strictEqual(gh.hits.length, before, 'a pinned version that is cached needs no network');
    const unknown = await modulesLib.resolveBuiltIn('screentime', { source: 'github', version: '7.7.7' }, ctx);
    assert.strictEqual(unknown.code, 'bundled()');
    assert.match(unknown.warning, /version 7\.7\.7 is not released.*using the bundled 0\.1\.0/);

    process.env.TBOX_GITHUB_API = 'http://127.0.0.1:1';
    const offlineLatest = await modulesLib.resolveBuiltIn('screentime', { source: 'github', version: 'latest' }, ctx);
    assert.strictEqual(offlineLatest.code, 'st0100()');
    assert.match(offlineLatest.warning, /using the cached 0\.10\.0/);
    const offlinePinned = await modulesLib.resolveBuiltIn('screentime', { source: 'github', version: '0.3.0' }, ctx);
    assert.strictEqual(offlinePinned.code, 'bundled()');
    assert.match(offlinePinned.warning, /using the bundled 0\.1\.0/);

    const bare = await modulesLib.resolveBuiltIn('screentime', { source: 'github', version: 'latest' }, { bundledDir: makeBundledDir(), cacheDir: null });
    assert.strictEqual(bare.code, null);
    assert.match(bare.warning, /no bundled Screen Time/);
});

test('Screen Time from GitHub is refused when it does not match the published digest', async (t) => {
    const gh = await startFakeGitHub({ '0.2.0': 'tampered()' }, { badDigest: true });
    t.after(() => gh.close());
    withEnv(t, { TBOX_GITHUB_API: gh.url });
    const cacheDir = path.join(tmpDir(), 'userscripts');
    const r = await modulesLib.resolveBuiltIn('screentime', { source: 'github', version: 'latest' }, { bundledDir: addScreenTime(makeBundledDir(), '0.1.0', 'bundled()'), cacheDir });
    assert.strictEqual(r.code, 'bundled()');
    assert.match(r.warning, /integrity check failed/);
    assert.ok(!fs.existsSync(path.join(cacheDir, 'screentime-0.2.0.js')), 'and it is not cached');
});

test('custom modules: https only, fetched on every launch, saved copy when offline, skipped when never loaded', async (t) => {
    for (const bad of ['', 'x.js', 'http://a.example/x.js', 'ftp://a.example/x.js', 'https://', 'https://a.example/x y.js', 'javascript:alert(1)', 'https://' + 'a'.repeat(500), null, 5]) {
        assert.throws(() => modulesLib.validateUrl(bad), { status: 400 }, String(bad));
    }
    assert.strictEqual(modulesLib.validateUrl('  https://a.example/dir/mod.js?x=1 '), 'https://a.example/dir/mod.js?x=1');
    assert.strictEqual(modulesLib.displayName('https://a.example/dir/mod.js?x=1'), 'mod.js · a.example');

    withEnv(t, { TBOX_ALLOW_HTTP_MODULES: '1' });
    const site = await startFakeSite({ '/a.js': 'a1()', '/page.js': '<!DOCTYPE html><html></html>', '/empty.js': '  ', '/big.js': 'x'.repeat(5 * 1024 * 1024 + 10) });
    const ctx = { cacheDir: path.join(tmpDir(), 'userscripts') };
    const entry = (p) => ({ id: modulesLib.customId(site.url + p), url: site.url + p, enabled: true });

    assert.strictEqual(await modulesLib.fetchCustom(site.url + '/a.js', ctx), 'a1()');
    await assert.rejects(modulesLib.fetchCustom(site.url + '/page.js', ctx), /web page, not a script/);
    await assert.rejects(modulesLib.fetchCustom(site.url + '/empty.js', ctx), /empty/);
    await assert.rejects(modulesLib.fetchCustom(site.url + '/big.js', ctx), /larger than/);
    await assert.rejects(modulesLib.fetchCustom(site.url + '/missing.js', ctx), /HTTP 404/);

    site.files['/a.js'] = 'a2()';
    const list = await modulesLib.resolveModules({ screentime: { source: 'off' }, custom: [entry('/a.js'), Object.assign(entry('/page.js'), { enabled: false }), entry('/missing.js')] }, ctx);
    assert.deepStrictEqual(list.map((m) => m.code), ['a2()', null], 'an edit arrives on the next launch; a disabled module is not even fetched');
    assert.match(list[1].warning, /Could not download missing\.js · 127\.0\.0\.1:\d+ \(HTTP 404.*\); skipped/);

    await site.close();
    const offline = await modulesLib.resolveModules({ screentime: { source: 'off' }, custom: [entry('/a.js')] }, ctx);
    assert.strictEqual(offline[0].code, 'a2()');
    assert.match(offline[0].warning, /using the saved copy/);
    modulesLib.forgetCustom(ctx.cacheDir, entry('/a.js').id);
    assert.strictEqual((await modulesLib.resolveModules({ screentime: { source: 'off' }, custom: [entry('/a.js')] }, ctx))[0].code, null);
});

test('modules are never fetched over a connection whose certificate cannot be checked', async (t) => {
    const plain = await startFakeSite({ '/mod.js': 'plain()' });
    const site = await startSelfSignedSite({
        '/mod.js': 'tampered()',
        '/repos/alfrededison/tizen-ytmod/releases?per_page=100': JSON.stringify([{ tag_name: 'screentime-v9.0.0', assets: [{ name: 'screentime.js', browser_download_url: 'https://localhost:1/x' }] }])
    }, { '/down.js': plain.url + '/mod.js' });
    t.after(() => Promise.all([site.close(), plain.close()]));
    const warnings = [];
    const cacheDir = path.join(tmpDir(), 'userscripts');
    const ctx = { bundledDir: addScreenTime(makeBundledDir(), '0.1.0', 'bundled()'), cacheDir, log: (m) => warnings.push(m) };

    // What the TizenTube download and the Installer do for TVs with old root
    // certificates: say so and go on. Fine there, the content is verified.
    assert.strictEqual((await fetchLite.download(site.url + '/mod.js', {}, (m) => warnings.push(m))).toString(), 'tampered()');
    assert.match(warnings.join('\n'), /without verification/i);
    await assert.rejects(fetchLite.download(site.url + '/mod.js', { strictTls: true }), /self.signed|certificate/i);

    await assert.rejects(modulesLib.fetchCustom(site.url + '/mod.js', ctx), /self.signed|certificate/i);
    const entry = { id: modulesLib.customId(site.url + '/mod.js'), url: site.url + '/mod.js', enabled: true };
    withEnv(t, { TBOX_GITHUB_API: site.url });
    await assert.rejects(modulesLib.listVersions('screentime'), /self.signed|certificate/i);
    const list = await modulesLib.resolveModules({ screentime: { source: 'github', version: 'latest' }, custom: [entry] }, ctx);
    assert.deepStrictEqual(list.map((m) => m.code), ['bundled()', null]);
    assert.match(list[0].warning, /certificate.*using the bundled 0\.1\.0/i);
    assert.match(list[1].warning, /certificate.*skipped/i);
    assert.ok(!fs.existsSync(cacheDir) || fs.readdirSync(cacheDir).length === 0, 'nothing from that server was kept');

    // With the certificate trusted, the same downloads work, but a hop from
    // https down to http does not.
    const before = https.globalAgent.options.ca;
    https.globalAgent.options.ca = [site.pem];
    t.after(() => { https.globalAgent.options.ca = before; });
    assert.strictEqual(await modulesLib.fetchCustom(site.url + '/mod.js', ctx), 'tampered()');
    await assert.rejects(modulesLib.fetchCustom(site.url + '/down.js', ctx), /redirect from https to http:/);
    assert.strictEqual((await fetchLite.download(site.url + '/down.js', {})).toString(), 'plain()', 'other downloads may still follow it');
});

test('one module that cannot even be read from disk does not take the others, or Screen Time, with it', async (t) => {
    withEnv(t, { TBOX_ALLOW_HTTP_MODULES: '1', TBOX_GITHUB_API: 'http://127.0.0.1:1' });
    const site = await startFakeSite({ '/ok.js': 'ok()' });
    t.after(() => site.close());
    const cacheDir = path.join(tmpDir(), 'userscripts');
    const ctx = { bundledDir: addScreenTime(makeBundledDir(), '0.1.0', 'bundled()'), cacheDir };
    const entry = (url) => ({ id: modulesLib.customId(url), url, enabled: true });
    const gone = entry('http://127.0.0.1:1/gone.js');
    // Cache entries that exist but cannot be read as files.
    fs.mkdirSync(path.join(cacheDir, 'screentime-0.2.0.js'), { recursive: true });
    fs.mkdirSync(path.join(cacheDir, 'custom-' + gone.id + '.js'));

    const list = await modulesLib.resolveModules({ screentime: { source: 'github', version: '0.2.0' }, custom: [gone, entry(site.url + '/ok.js')] }, ctx);
    assert.deepStrictEqual(list.map((m) => m.code), ['bundled()', null, 'ok()']);
    assert.match(list[0].warning, /could not be loaded as configured \(EISDIR.*using the bundled 0\.1\.0/);
    assert.match(list[1].warning, /Could not load gone\.js.*EISDIR.*skipped/);
    const latest = await modulesLib.resolveBuiltIn('screentime', { source: 'github', version: 'latest' }, ctx);
    assert.strictEqual(latest.code, 'bundled()', 'the newest cached version being unreadable ends at the bundled copy too');
});

test('module state: stored as the page gave it, garbage refused', () => {
    const dir = tmpDir();
    const ms = createModState(dir, 'screentime');
    assert.strictEqual(ms.get(), null);

    const state = stateWithPin('4321', { usedSec: 99 });
    assert.strictEqual(ms.save(JSON.stringify(state)), true);
    for (const bad of ['{nope', '[1]', 'null', '"text"', 5, undefined, JSON.stringify({ x: 'y'.repeat(70000) })]) {
        assert.strictEqual(ms.save(bad), false, String(bad).slice(0, 20));
    }
    assert.deepStrictEqual(createModState(dir, 'screentime').get(), state, 'a refused save leaves the stored state alone');
    assert.strictEqual(createModState(null, 'screentime').save(JSON.stringify(state)), true, 'works without a data folder');
});

test('parent PIN: the one set last in any module counts, five wrong ones lock', () => {
    let now = 1000;
    const states = createModStates(null);
    const pin = createParentPin(states, null, () => now);
    assert.strictEqual(pin.has(), false);
    assert.deepStrictEqual(pin.verify('0000'), { ok: true }, 'no PIN, nothing to check');
    states['math-tube'].save(JSON.stringify(stateWithPin('1111', { pinAt: 500 })));
    assert.strictEqual(pin.has(), true);
    assert.deepStrictEqual(pin.verify('1111'), { ok: true });
    states.screentime.save(JSON.stringify(stateWithPin('2222')));
    assert.deepStrictEqual(pin.verify('1111'), { ok: true }, 'one without a date is older');
    states.screentime.save(JSON.stringify(stateWithPin('4321', { pinAt: 600 })));

    assert.deepStrictEqual(pin.verify('4321'), { ok: true });
    for (const wrong of ['1111', undefined, '43210', 'abcd']) assert.strictEqual(pin.verify(wrong).status, 403, String(wrong));
    assert.strictEqual(pin.verify('0000').status, 429, 'the fifth wrong PIN locks');
    assert.strictEqual(pin.verify('4321').status, 429, 'the right one waits too');
    now += 60000;
    assert.deepStrictEqual(pin.verify('4321'), { ok: true });
    // Set in the launcher, it is the one the modules get.
    for (const bad of [undefined, 1234, '123', '12345', 'abcd']) assert.strictEqual(pin.set(bad), false, String(bad));
    assert.strictEqual(pin.set('5555'), true);
    assert.deepStrictEqual([pin.verify('5555').ok, pin.verify('4321').ok], [true, false]);
    assert.ok(pin.record().pinAt > 600);
    // Three wrong ones in YouTube after that leave two here.
    states.screentime.save(JSON.stringify(stateWithPin('4321', { pinAt: 600, pinFails: 3, pinTriedAt: now + 1000 })));
    assert.match(pin.verify('0000').error, /1 tries left/);
});

test('parent PIN: wrong ones and the lockout are remembered across a service restart', () => {
    const dir = tmpDir();
    let now = Date.UTC(2026, 11, 15, 10);
    const start = () => createParentPin(createModStates(dir), dir, () => now);
    createModStates(dir).screentime.save(JSON.stringify(stateWithPin('4321')));
    let ms = start();
    for (let i = 0; i < 3; i++) assert.strictEqual(ms.verify('0000').status, 403);
    ms = start();
    assert.match(ms.verify('0000').error, /1 tries left/);
    assert.strictEqual(start().verify('0000').status, 429, 'the fifth wrong PIN, counted over three runs');
    now += 30000;
    assert.match(start().verify('4321').error, /Try again in 30 s/);
    // The page saving its state does not clear our count.
    createModStates(dir).screentime.save(JSON.stringify(stateWithPin('4321', { savedAt: 2000 })));
    assert.strictEqual(start().verify('4321').status, 429);
    // A clock set back does not make the wait longer than a minute.
    now -= 86400000;
    assert.match(start().verify('4321').error, /Try again in 60 s/);
    now += 60000;
    assert.deepStrictEqual(start().verify('4321'), { ok: true });
    assert.strictEqual(start().verify('0000').error, 'Wrong PIN. 4 tries left.', 'the right PIN cleared the count');
    start().set('8765');
    assert.deepStrictEqual(start().verify('8765'), { ok: true }, 'a PIN set here is kept');
    fs.writeFileSync(path.join(dir, 'pin.json'), '{broken');
    assert.deepStrictEqual(start().verify('4321'), { ok: true }, 'an unreadable count starts again');
});

// ---- injector ------------------------------------------------------------------

async function setupFlow(t, { device, devtools, store, modStates, parentPin, bundledDir, syncMs } = {}) {
    const dt = await startFakeDevtools(devtools || {});
    const sdbd = await startFakeSdbd([[/^0 debug TboxYtMod1\.YouTube$/, `... successfully launched pid = 4242 with debug 1 port: ${dt.port}\n`]], { keepOpen: true });
    const devApi = await startFakeDevApi(device || { developerMode: '1', developerIP: '127.0.0.1', ip: '127.0.0.1' });
    const launched = [];
    const inj = createInjector({
        tv: fakeTv(launched),
        store: store || storeLib.createStore(tmpDir()),
        modStates,
        parentPin,
        bundledDir: bundledDir || makeBundledDir('1.15.2'),
        sdb: { port: sdbd.port },
        devInfo: { url: devApi.url },
        youtubeUrl: YT + '/tv',
        devtoolsTimeoutMs: 3000,
        syncMs,
        quiet: true
    });
    t.after(async () => { inj.reset(); await dt.close(); await sdbd.close(); await devApi.close(); });
    return { dt, sdbd, inj, launched };
}

// Runtime.evaluate calls that inject a script (not the outcome polls or toasts).
const injections = (dt) => dt.calls.filter((c) => c.method === 'Runtime.evaluate' && /return "scheduled";\}\)\(\)$/.test(c.params.expression));

test('full flow: dev mode -> script -> debug relaunch -> DevTools -> YouTube -> inject once in the main frame', async (t) => {
    const { dt, sdbd, inj } = await setupFlow(t);
    await inj.prepare();
    assert.strictEqual(inj.state.phase, 'handover');
    await inj.launchDebug();
    await waitFor(() => inj.state.phase === 'running');

    assert.deepStrictEqual(sdbd.commands, ['shell:0 debug TboxYtMod1.YouTube']);
    const methods = dt.calls.map((c) => c.method);
    assert.deepStrictEqual(methods.slice(0, 5), ['(connect)', 'Runtime.enable', 'Page.enable', 'Page.setBypassCSP', 'Page.navigate']);
    assert.strictEqual(dt.calls[4].params.url, YT + '/tv');
    const evals = dt.calls.filter((c) => c.method === 'Runtime.evaluate');
    assert.strictEqual(evals[0].params.contextId, 9, 'only the YouTube main-frame context gets the script');
    assert.match(evals[0].params.expression, /window\.__tt = "bundled"/);
    assert.match(evals[0].params.expression, /if\(document\.body\)run\(\)/, 'the script waits for <body>');
    assert.ok(evals.some((e) => /__ytmodState\?JSON/.test(e.params.expression)), 'the outcome is polled');
    await waitFor(() => dt.calls.some((c) => c.method === 'Runtime.evaluate' && /YT Mod: TizenTube 1\.15\.2 \(bundled\)/.test(c.params.expression)));
    assert.deepStrictEqual(inj.state.steps.map((s) => s.status), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);

    // YouTube exits -> DevTools closes -> idle again.
    dt.closeClients();
    await waitFor(() => inj.state.phase === 'idle');
});

test('wrong Developer Mode host fails before the UI exits', async (t) => {
    const { inj, sdbd } = await setupFlow(t, { device: { developerMode: '1', developerIP: '192.168.1.5', ip: '192.168.1.20' } });
    await assert.rejects(inj.prepare(), /127\.0\.0\.1/);
    assert.strictEqual(inj.state.phase, 'error');
    assert.strictEqual(inj.state.steps[0].status, 'fail');
    assert.strictEqual(sdbd.commands.length, 0);
});

test('an unexpected failure while preparing is recorded as an error and does not block the next launch', async (t) => {
    const real = storeLib.createStore(tmpDir());
    let broken = true;
    const store = Object.assign({}, real, { get: () => { if (broken) throw new Error('settings exploded'); return real.get(); } });
    const { inj } = await setupFlow(t, { store });
    await assert.rejects(inj.prepare(), /settings exploded/);
    assert.deepStrictEqual([inj.state.phase, inj.state.error], ['error', 'settings exploded']);
    broken = false;
    assert.strictEqual((await inj.prepare()).phase, 'handover', 'not "Already starting"');
});

test('a throwing userscript is reported and a red toast is shown', async (t) => {
    const { dt, inj } = await setupFlow(t, { devtools: { evaluateThrows: true } });
    await inj.prepare();
    await inj.launchDebug();
    await waitFor(() => inj.state.phase === 'error');
    assert.match(inj.state.error, /Userscript threw: TypeError: boom/);
    await waitFor(() => dt.calls.some((c) => c.method === 'Runtime.evaluate' && /#b8352e/.test(c.params.expression)));
});

test('a failed debug launch brings the UI back to show the error', async (t) => {
    const { inj, launched, sdbd } = await setupFlow(t);
    await sdbd.close();
    await inj.prepare();
    await assert.rejects(inj.launchDebug());
    assert.strictEqual(inj.state.steps.find((s) => s.key === 'debug').status, 'fail');
    assert.deepStrictEqual(launched, ['TboxYtMod1.YouTube']);
});

test('modules are injected before TizenTube: the built-in ones with their saved state first, then custom ones', async (t) => {
    withEnv(t, { TBOX_ALLOW_HTTP_MODULES: '1' });
    const site = await startFakeSite({ '/one.js': 'window.__one = 1;', '/two.js': 'window.__two = 2;' });
    t.after(() => site.close());
    const dataDir = tmpDir();
    const store = storeLib.createStore(dataDir);
    store.set({ modules: { screentime: { source: 'bundled' }, custom: [{ url: site.url + '/one.js' }, { url: site.url + '/gone.js' }, { url: site.url + '/two.js' }] } });
    const modStates = createModStates(dataDir);
    const modState = modStates.screentime;
    const seed = stateWithPin('1234', { usedSec: 600, note: 'line\u2028separator' });
    modState.save(JSON.stringify(seed));
    modStates['math-tube'].save(JSON.stringify({ v: 1, due: true }));
    const newer = JSON.stringify(stateWithPin('1234', { usedSec: 720, savedAt: 2000 }));
    const { dt, inj } = await setupFlow(t, {
        store, modStates, parentPin: createParentPin(modStates, dataDir), syncMs: 20,
        bundledDir: addModule(addScreenTime(makeBundledDir('1.15.2'), '0.1.0', 'window.__st = "screen time";'), 'math-tube', '0.3.0', 'window.__mt = "math tube";'),
        devtools: { dirty: [newer], mathDirty: ['{"v":1,"due":false}'] }
    });

    await inj.prepare();
    assert.strictEqual(inj.state.steps.find((s) => s.key === 'script').detail,
        `TizenTube 1.15.2 (bundled) + Screen Time 0.1.0 (bundled) + Math Tube 0.3.0 (bundled) + one.js · ${site.url.slice(7)} + two.js · ${site.url.slice(7)}`);
    assert.deepStrictEqual(inj.state.modules.map((m) => m.loaded), [true, true, true, false, true]);
    await inj.launchDebug();
    await waitFor(() => inj.state.phase === 'running');

    const sent = injections(dt);
    assert.deepStrictEqual(sent.map((c) => c.params.contextId), [9, 9, 9, 9, 9], 'all in the YouTube main-frame context');
    const [st, mt, one, two, tt] = sent.map((c) => c.params.expression);
    assert.match(st, /^window\.__ytmodHost=\{"api":1,"seed":\{.*"usedSec":600.*\},"launchId":"\d+","pin":\{"pin":\{"scheme":1.*"pinFails":0.*?\}\};\(function\(\)\{if\(window\.__ytmodState_screentime\)/);
    assert.ok(st.includes('line\\u2028separator') && !st.includes('\u2028'), 'line separators in the seed are escaped for old engines');
    assert.match(st, /window\.__st = "screen time";/);
    assert.ok(!/if\(document\.body\)run\(\)/.test(st), 'Screen Time does not wait for <body>: it must see keys first');
    assert.match(mt, /^window\.__ytmodMathHost=\{"api":1,"seed":\{"v":1,"due":true\},"launchId":"\d+","pin":\{"pin":\{"scheme":1.*"pinFails":0.*?\}\};\(function\(\)\{if\(window\.__ytmodState_math_tube\)/);
    assert.ok(!/if\(document\.body\)run\(\)/.test(mt), 'and neither does Math Tube');
    assert.match(one, /window\.__one = 1;[\s\S]*if\(document\.body\)run\(\)/);
    assert.match(two, /window\.__two = 2;/);
    assert.match(tt, /window\.__tt = "bundled"/);
    assert.ok(!/__ytmod(Math)?Host/.test(one + two + tt), 'only the built-in modules get a host object');

    // The start toast names what was loaded and what was skipped.
    await waitFor(() => dt.calls.some((c) => c.method === 'Runtime.evaluate' && /YT Mod: TizenTube 1\.15\.2 \(bundled\) \+ Screen Time 0\.1\.0 \(bundled\) \+ Math Tube 0\.3\.0 \(bundled\) \+ one\.js[^"]*\+ two\.js[^"]*Could not download gone\.js[^"]*skipped/.test(c.params.expression)));

    // The changed states are fetched and stored for the next launch, each in its own file.
    await waitFor(() => modState.get().usedSec === 720 && modStates['math-tube'].get().due === false);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'math-tube-state.json'), 'utf8')), { v: 1, due: false });
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'screentime-state.json'), 'utf8')).usedSec, 720);
    dt.closeClients();
    await waitFor(() => inj.state.phase === 'idle');
});

test('a module that throws is reported in a toast and the log, and YouTube still runs', async (t) => {
    const store = storeLib.createStore(tmpDir());
    const { dt, inj } = await setupFlow(t, {
        store,
        bundledDir: addScreenTime(makeBundledDir('1.15.2'), '0.1.0', 'throw new Error("boom")'),
        devtools: { failKeys: ['__ytmodState_screentime'] }
    });
    await inj.prepare();
    await inj.launchDebug();
    await waitFor(() => inj.state.phase === 'running');
    await waitFor(() => inj.state.log.some((l) => /Module Screen Time 0\.1\.0 \(bundled\) threw: TypeError: boom/.test(l.msg)));
    await waitFor(() => dt.calls.some((c) => c.method === 'Runtime.evaluate' && /Screen Time 0\.1\.0 \(bundled\) failed[^)]*#b8352e/.test(c.params.expression)));
    assert.strictEqual(inj.state.error, null);
});

test('built-in modules switched off are not injected', async (t) => {
    const store = storeLib.createStore(tmpDir());
    store.set({ modules: { screentime: { source: 'off' }, 'math-tube': { source: 'off' } } });
    const bundledDir = addModule(addScreenTime(makeBundledDir('1.15.2'), '0.1.0', 'window.__st = 1;'), 'math-tube', '0.1.0', 'window.__mt = 1;');
    const { dt, inj } = await setupFlow(t, { store, bundledDir });
    await inj.prepare();
    await inj.launchDebug();
    await waitFor(() => inj.state.phase === 'running');
    assert.strictEqual(injections(dt).length, 1);
    assert.deepStrictEqual(inj.state.modules, []);
});

// ---- local API -----------------------------------------------------------------

function call(port, method, p, { json, origin } = {}) {
    return new Promise((resolve, reject) => {
        const headers = {};
        if (origin) headers.Origin = origin;
        if (json) headers['Content-Type'] = 'application/json';
        const req = http.request({ host: '127.0.0.1', port, method, path: p, headers, agent: false }, (res) => {
            let s = '';
            res.on('data', (c) => (s += c));
            res.on('end', () => resolve({ status: res.statusCode, body: s ? JSON.parse(s) : null }));
        });
        req.on('error', reject);
        if (json) req.write(JSON.stringify(json));
        req.end();
    });
}

test('local API: web pages are refused; launch answers before the debug relaunch', async (t) => {
    const { inj, dt } = await setupFlow(t);
    const store = storeLib.createStore(tmpDir());
    const api = createServer({ port: 0, injector: inj, store, tv: fakeTv(), bundledDir: makeBundledDir('1.15.2') });
    const port = await new Promise((r) => api.listen('127.0.0.1', r));
    t.after(() => api.close());

    assert.strictEqual((await call(port, 'GET', '/api/state', { origin: 'https://evil.example' })).status, 403);
    const st = await call(port, 'GET', '/api/state');
    assert.strictEqual(st.body.phase, 'idle');
    assert.deepStrictEqual(st.body.settings, { source: 'bundled', version: 'latest', launch: 'debug', modules: DEFAULT_MODULES });

    const saved = await call(port, 'POST', '/api/settings', { json: { source: 'npm', version: '1.15.1', modules: { screentime: { source: 'off' } } } });
    assert.deepStrictEqual(saved.body.settings, { source: 'npm', version: '1.15.1', launch: 'debug', modules: DEFAULT_MODULES }, 'this route cannot touch the modules');

    const launch = await call(port, 'POST', '/api/launch', { json: {} });
    assert.strictEqual(launch.status, 200);
    assert.strictEqual(launch.body.exit, true);
    await waitFor(() => inj.state.phase === 'running');
    assert.ok(dt.calls.some((c) => c.method === 'Page.navigate'));
});

// The local API in window mode, with both built-in modules.
async function setupWindowMode(t, dataDir, savedPin) {
    const store = storeLib.createStore(dataDir);
    store.set({ launch: 'window' });
    const modStates = createModStates(dataDir);
    if (savedPin) modStates.screentime.save(JSON.stringify(stateWithPin(savedPin)));
    const parentPin = createParentPin(modStates, dataDir);
    const launcherKey = createLauncherKey(dataDir, parentPin);
    const bundledDir = addModule(addScreenTime(makeBundledDir('1.15.2'), '0.1.0', 'window.__st = 1;'), 'math-tube', '0.3.0', 'window.__mt = 1;');
    const { inj, sdbd } = await setupFlow(t, { store, modStates, parentPin, bundledDir, device: { developerMode: '0', developerIP: '', ip: '127.0.0.1' } });
    const api = createServer({ port: 0, injector: inj, store, parentPin, launcherKey, tv: fakeTv(), bundledDir });
    const port = await new Promise((r) => api.listen('127.0.0.1', r));
    t.after(() => api.close());
    return { inj, sdbd, store, modStates, parentPin, launcherKey, port, post: (p, json) => call(port, 'POST', p, { json }) };
}

test('window mode: the UI gets the scripts, needs no Developer Mode, and reports back with its token', async (t) => {
    const dataDir = tmpDir();
    const { inj, sdbd, modStates, parentPin, port, post } = await setupWindowMode(t, dataDir, '2580');

    assert.strictEqual((await post('/api/settings', { launch: 'sideways' })).body.settings.launch, 'debug');
    assert.strictEqual((await post('/api/settings', { launch: 'window' })).body.settings.launch, 'window');
    assert.strictEqual(storeLib.createStore(dataDir).get().launch, 'window', 'kept on disk');
    assert.strictEqual((await post('/api/window/result', { token: null, results: {} })).status, 409, 'nothing was launched yet');

    // There is a PIN, so its hash only goes to a launcher that was let in with it.
    const key = 'ab'.repeat(16);
    for (const body of [{}, { key }, { key: 'x' }]) {
        const refused = await post('/api/launch', body);
        assert.deepStrictEqual([refused.status, refused.body.code, refused.body.window], [403, 'key', undefined]);
    }
    assert.strictEqual(inj.state.phase, 'idle', 'nothing was started');
    const wrong = await post('/api/window/pair', { key, pin: '0000' });
    assert.deepStrictEqual([wrong.status, wrong.body.code, wrong.body.triesLeft], [403, 'pin', 4]);
    assert.strictEqual((await post('/api/launch', { key })).status, 403);
    assert.strictEqual((await post('/api/window/pair', { key: 'x', pin: '2580' })).status, 400);
    assert.strictEqual((await post('/api/window/pair', { key, pin: '2580' })).status, 200);

    const launch = await post('/api/launch', { key });
    assert.deepStrictEqual([launch.status, launch.body.exit], [200, false]);
    const job = launch.body.window;
    assert.strictEqual((await post('/api/launch', { key: 'cd'.repeat(16) })).status, 403, 'and this does not end the launch above');
    assert.strictEqual(job.url, YT + '/tv');
    assert.deepStrictEqual(job.scripts.map((s) => [s.id, s.hostName, s.api, s.required]), [
        ['screentime', '__ytmodHost', '__ytmodScreenTime', true], ['math-tube', '__ytmodMathHost', '__ytmodMathTube', true], ['tizentube', undefined, undefined, true]
    ], 'Screen Time first');
    const hash = modStates.screentime.get().pin.hash;
    assert.strictEqual(job.scripts[0].host.seed.pin.hash, hash, 'the page starts from the saved state');
    assert.deepStrictEqual([job.scripts[1].host.seed, job.scripts[1].host.pin.pin.hash], [null, hash], 'and Math Tube knows the PIN');
    assert.match(job.toast, /TizenTube 1\.15\.2 \(bundled\) \+ Screen Time 0\.1\.0 \(bundled\) \+ Math Tube 0\.3\.0/);
    assert.deepStrictEqual(inj.state.steps.map((s) => s.key), ['script', 'inject']);
    assert.ok(!JSON.stringify((await call(port, 'GET', '/api/state')).body).includes(job.token), 'the token is only for the launcher that asked');

    // The states: only with the token, only if usable, and larger than other bodies may be.
    const next = JSON.stringify(Object.assign(stateWithPin('1111', { pinAt: 5 }), { pad: '"'.repeat(20000) }));
    assert.strictEqual((await post('/api/window/state', { token: 'x', id: 'math-tube', state: next })).status, 409);
    assert.strictEqual((await post('/api/window/state', { token: job.token, id: 'math-tube', state: '[]' })).status, 400);
    assert.strictEqual((await post('/api/window/state', { token: job.token, id: 'tizentube', state: next })).status, 400);
    assert.strictEqual(parentPin.verify('2580').ok, true, 'nothing was changed by those');
    assert.strictEqual((await post('/api/window/state', { token: job.token, id: 'math-tube', state: next })).status, 200);
    assert.strictEqual(parentPin.verify('1111').ok, true);
    assert.deepStrictEqual([modStates['math-tube'].get().pad.length, modStates.screentime.get().pin.hash], [20000, hash], 'each has its own');

    assert.strictEqual((await post('/api/window/result', { token: job.token, results: { screentime: 'Error: st', 'math-tube': null, tizentube: null } })).status, 200);
    assert.strictEqual(inj.state.phase, 'running');
    assert.ok(inj.state.log.some((l) => /Module Screen Time.* threw: Error: st/.test(l.msg)));
    await post('/api/window/result', { token: job.token, results: { screentime: null, 'math-tube': null, tizentube: 'TypeError: boom\n    at x' } });
    assert.deepStrictEqual([inj.state.phase, inj.state.error], ['error', 'Userscript threw: TypeError: boom']);

    // It did not work: the launcher asks for the other way, which needs Developer Mode.
    await post('/api/window/result', { token: job.token, error: 'The TV did not open a window' });
    const other = await post('/api/launch', { debug: true });
    assert.strictEqual(other.status, 500);
    assert.match(other.body.error, /Developer Mode must be ON/);
    assert.ok(other.body.state.log.some((l) => /Own window: The TV did not open a window/.test(l.msg)), 'the first reason stays in the log');
    assert.strictEqual((await post('/api/window/state', { token: job.token, id: 'screentime', state: '{}' })).status, 409, 'the old launch is over');
    assert.strictEqual(sdbd.commands.length, 0, 'sdbd was never asked');
});

test('window mode: only who knew the PIN when it was set or entered is known, not who asked last before', async (t) => {
    const [mine, other] = ['aa'.repeat(16), 'bb'.repeat(16)];
    const dataDir = tmpDir();
    const w = await setupWindowMode(t, dataDir);
    const launchStatus = async (key) => (await w.post('/api/launch', { key })).status;

    // Without a PIN anyone may launch, and "pairing" leaves nothing behind.
    assert.strictEqual(await launchStatus(other), 200);
    assert.strictEqual((await w.post('/api/window/pair', { key: other, pin: '0000' })).status, 200);
    const job = (await w.post('/api/launch', { key: mine })).body.window;
    assert.strictEqual(fs.existsSync(path.join(dataDir, 'launcher-key.json')), false);

    // The PIN is set in YouTube, in the window `mine` opened.
    await w.post('/api/window/state', { token: job.token, id: 'math-tube', state: JSON.stringify(stateWithPin('2580', { pinAt: 5 })) });
    assert.strictEqual(w.parentPin.has(), true);
    assert.deepStrictEqual([await launchStatus(other), await launchStatus(mine)], [403, 200]);
    assert.strictEqual(createLauncherKey(dataDir, w.parentPin).knows(mine), true, 'remembered over a restart');
    assert.ok(!fs.readFileSync(path.join(dataDir, 'launcher-key.json'), 'utf8').includes(mine), 'only its hash is stored');

    // Another one that sets a new PIN had to know the old one.
    assert.strictEqual((await w.post('/api/modules/pin', { key: other, pin: '0000', newPin: '1470' })).status, 403);
    assert.strictEqual(await launchStatus(other), 403);
    assert.strictEqual((await w.post('/api/modules/pin', { key: other, pin: '2580', newPin: '1470' })).status, 200);
    assert.deepStrictEqual([await launchStatus(other), await launchStatus(mine)], [200, 403]);

    // A launch from before the PIN, which was then set in the launcher: it can
    // neither bring a PIN of its own nor get at the real one.
    const e = await setupWindowMode(t, tmpDir());
    const early = (await e.post('/api/launch', { key: other })).body.window;
    assert.strictEqual((await e.post('/api/modules/pin', { key: mine, newPin: '2580' })).status, 200);
    const forged = JSON.stringify(stateWithPin('6666', { pinAt: Date.now() + 1e6 }));
    const refused = await e.post('/api/window/state', { token: early.token, id: 'math-tube', state: forged });
    assert.deepStrictEqual([refused.status, e.modStates['math-tube'].get(), e.parentPin.verify('2580').ok], [403, null, true]);

    // A PIN that is set while the scripts are being resolved.
    const r = await setupWindowMode(t, tmpDir());
    const prepare = r.inj.prepare;
    r.inj.prepare = (windowMode) => prepare(windowMode).then(() => { r.parentPin.set('2580'); });
    const late = await r.post('/api/launch', { key: other });
    assert.deepStrictEqual([late.status, late.body.code, late.body.window, r.inj.state.phase], [403, 'key', undefined, 'idle']);

    // A PIN set in debug mode: nobody here was part of it.
    const d = await setupWindowMode(t, tmpDir());
    await d.post('/api/window/pair', { key: other, pin: '' });
    d.modStates.screentime.save(JSON.stringify(stateWithPin('2580')));
    assert.strictEqual((await d.post('/api/launch', { key: other })).status, 403);
});

test('local API: modules can be changed freely until there is a PIN, then only with it', async (t) => {
    withEnv(t, { TBOX_ALLOW_HTTP_MODULES: '1', TBOX_GITHUB_API: 'http://127.0.0.1:1' });
    const site = await startFakeSite({ '/mod.js': 'window.__mod = 1;', '/page.js': '<html></html>' });
    t.after(() => site.close());
    const dataDir = tmpDir();
    const store = storeLib.createStore(dataDir);
    const modStates = createModStates(dataDir);
    const modState = modStates.screentime;
    const bundledDir = addScreenTime(makeBundledDir('1.15.2'), '0.1.0', 'window.__st = 1;');
    const parentPin = createParentPin(modStates, dataDir);
    const { inj } = await setupFlow(t, { store, modStates, parentPin, bundledDir });
    const api = createServer({ port: 0, injector: inj, store, parentPin, tv: fakeTv(), bundledDir });
    const port = await new Promise((r) => api.listen('127.0.0.1', r));
    t.after(() => api.close());
    const post = (p, json) => call(port, 'POST', p, { json });

    let view = (await call(port, 'GET', '/api/state')).body.moduleSettings;
    assert.deepStrictEqual(view, {
        screentime: { source: 'bundled', version: 'latest', bundled: '0.1.0' }, 'math-tube': { source: 'bundled', version: 'latest', bundled: null },
        custom: [], max: 10, locked: false
    });
    assert.strictEqual((await call(port, 'POST', '/api/modules', { json: {}, origin: 'https://evil.example' })).status, 403);

    const versions = (await call(port, 'GET', '/api/modules/versions?id=screentime')).body;
    assert.deepStrictEqual([versions.bundled, versions.versions], ['0.1.0', []]);
    assert.ok(versions.error, 'GitHub being down is reported, not thrown');
    assert.strictEqual((await call(port, 'GET', '/api/modules/versions?id=nope')).status, 404);

    // No PIN yet: adding, switching and removing need none.
    assert.strictEqual((await post('/api/modules/add', { url: 'ftp://a.example/mod.js' })).status, 400);
    assert.strictEqual((await post('/api/modules/add', { url: site.url + '/page.js' })).status, 502);
    assert.strictEqual((await post('/api/modules/add', { url: site.url + '/gone.js' })).status, 502);
    const added = await post('/api/modules/add', { url: site.url + '/mod.js' });
    assert.strictEqual(added.status, 200, JSON.stringify(added.body));
    const mod = added.body.modules.custom[0];
    assert.deepStrictEqual([mod.name, mod.enabled], [`mod.js · ${site.url.slice(7)}`, true]);
    assert.strictEqual((await post('/api/modules/add', { url: site.url + '/mod.js' })).status, 409);
    assert.strictEqual((await post('/api/modules', { custom: { id: 'nope', enabled: false } })).status, 404);
    assert.strictEqual((await post('/api/modules', { custom: { id: mod.id, enabled: false } })).body.modules.custom[0].enabled, false);
    assert.strictEqual((await post('/api/modules', { screentime: { source: 'github', version: '0.2.0' } })).body.modules.screentime.version, '0.2.0');

    // The page sets a PIN inside YouTube; the service learns it from the state.
    modState.save(JSON.stringify(stateWithPin('2580')));
    view = (await call(port, 'GET', '/api/state')).body;
    assert.strictEqual(view.moduleSettings.locked, true);
    assert.ok(!JSON.stringify(view).includes(modState.get().pin.hash), 'the state never carries the PIN hash');

    for (const [p, json] of [['/api/modules', { screentime: { source: 'off' } }], ['/api/modules', { custom: { id: mod.id, remove: true } }],
        ['/api/modules/add', { url: site.url + '/mod.js?2' }], ['/api/modules/unlock', {}]]) {
        const res = await post(p, json);
        assert.deepStrictEqual([res.status, res.body.code], [403, 'pin'], p);
    }
    assert.strictEqual(store.get().modules.screentime.source, 'github', 'nothing changed');
    assert.strictEqual(store.get().modules.custom.length, 1);

    assert.strictEqual((await post('/api/modules/unlock', { pin: '2580' })).status, 200);
    assert.strictEqual((await post('/api/modules', { pin: '2580', custom: { id: mod.id, remove: true } })).body.modules.custom.length, 0);
    assert.ok(!fs.existsSync(path.join(store.cacheDir, 'custom-' + mod.id + '.js')), 'its saved copy is deleted');
    await post('/api/modules', { pin: '2580', 'math-tube': { source: 'off' } });
    const off = await post('/api/modules', { pin: '2580', screentime: { source: 'off' } });
    assert.deepStrictEqual([off.body.modules.screentime.source, off.body.modules.locked], ['off', true], 'the PIN stays, whatever is on');

    // Changed here, with the old one only.
    assert.strictEqual((await post('/api/modules/pin', { newPin: '1111' })).status, 403);
    assert.strictEqual((await post('/api/modules/pin', { pin: '2580', newPin: '11' })).status, 400);
    assert.strictEqual((await post('/api/modules/pin', { pin: '2580', newPin: '1470' })).body.modules.locked, true);
    assert.strictEqual((await post('/api/modules/unlock', { pin: '1470' })).status, 200);

    // Five wrong PINs lock the gate, also for the right one.
    for (let i = 0; i < 4; i++) assert.strictEqual((await post('/api/modules/unlock', { pin: '0000' })).status, 403);
    assert.strictEqual((await post('/api/modules/unlock', { pin: '0000' })).status, 429);
    assert.strictEqual((await post('/api/modules/unlock', { pin: '1470' })).status, 429);
});

test('local API: the first PIN can be set in the launcher, and a module that brings a later one from YouTube changes it', async (t) => {
    const store = storeLib.createStore(tmpDir());
    const modStates = createModStates(null);
    const parentPin = createParentPin(modStates, null);
    const { inj } = await setupFlow(t, { store, modStates, parentPin });
    const api = createServer({ port: 0, injector: inj, store, parentPin, tv: fakeTv(), bundledDir: makeBundledDir() });
    const port = await new Promise((r) => api.listen('127.0.0.1', r));
    t.after(() => api.close());
    const post = (p, json) => call(port, 'POST', p, { json });

    assert.strictEqual((await post('/api/modules/pin', { newPin: '1111' })).body.modules.locked, true);
    assert.strictEqual((await post('/api/modules', { 'math-tube': { source: 'off' } })).status, 403);
    modStates['math-tube'].save(JSON.stringify(stateWithPin('2222', { pinAt: Date.now() + 1000 })));
    assert.strictEqual((await post('/api/modules', { pin: '1111', 'math-tube': { source: 'off' } })).status, 403);
    assert.strictEqual((await post('/api/modules', { pin: '2222', 'math-tube': { source: 'off' } })).body.modules['math-tube'].source, 'off');
});

// ---- built bundle ----------------------------------------------------------------

const BUNDLE = path.join(__dirname, '../build/ytmod/service/dist/index.js');

test('built ES5 bundle boots and injects the real bundled TizenTube end to end', { skip: !fs.existsSync(BUNDLE) }, async (t) => {
    const dt = await startFakeDevtools();
    const sdbd = await startFakeSdbd([[/^0 debug TboxYtMod1\.YouTube$/, `launched with debug port: ${dt.port}\n`]], { keepOpen: true });
    const devApi = await startFakeDevApi({ developerMode: '1', developerIP: '127.0.0.1', ip: '127.0.0.1' });
    const child = spawn(process.execPath, [BUNDLE], {
        env: Object.assign({}, process.env, {
            TBOX_PORT: '18094', TBOX_SDB_PORT: String(sdbd.port), TBOX_DEVAPI_URL: devApi.url, TBOX_DATA_DIR: tmpDir()
        }),
        stdio: ['ignore', 'pipe', 'pipe']
    });
    t.after(async () => { child.kill(); await dt.close(); await sdbd.close(); await devApi.close(); });
    await new Promise((resolve, reject) => {
        let out = '';
        child.stdout.on('data', (c) => { out += c; if (/listening on port/.test(out)) resolve(); });
        child.on('exit', (code) => reject(new Error('bundle exited ' + code + ': ' + out)));
        setTimeout(() => reject(new Error('bundle did not start: ' + out)), 5000);
    });
    const launch = await call(18094, 'POST', '/api/launch', { json: {} });
    assert.strictEqual(launch.status, 200, JSON.stringify(launch.body));
    await waitFor(async () => true);
    const end = Date.now() + 8000;
    let state;
    while (Date.now() < end) {
        state = (await call(18094, 'GET', '/api/state')).body;
        if (state.phase === 'running' || state.phase === 'error') break;
        await new Promise((r) => setTimeout(r, 100));
    }
    assert.strictEqual(state.phase, 'running', JSON.stringify(state.steps));
    const meta = JSON.parse(fs.readFileSync(path.join(__dirname, '../build/ytmod/userscript/meta.json'), 'utf8'));
    assert.strictEqual(state.script.label, `TizenTube ${meta.version} (bundled)`);
    const [screenTime, mathTube, tizenTube] = injections(dt).map((c) => c.params.expression);
    assert.ok(tizenTube.length > 100000, 'the real userscript was sent');
    // The package's own builds of the modules go in first, with their host objects.
    const [stMeta, mtMeta] = ['screentime', 'math-tube'].map((id) => JSON.parse(fs.readFileSync(path.join(__dirname, `../build/ytmod/userscript/${id}.meta.json`), 'utf8')));
    assert.deepStrictEqual(state.modules, [
        { id: 'screentime', label: `Screen Time ${stMeta.version} (bundled)`, loaded: true, warning: null },
        { id: 'math-tube', label: `Math Tube ${mtMeta.version} (bundled)`, loaded: true, warning: null }
    ]);
    assert.match(mathTube, /^window\.__ytmodMathHost=\{"api":1,"seed":null,"launchId":"\d+","pin":\{"pin":null,.*?\}\};/);
    assert.ok(mathTube.includes(`/*! Math Tube ${mtMeta.version} |`) && mathTube.includes('__ytmodMathTube'));
    assert.match(screenTime, /^window\.__ytmodHost=\{"api":1,"seed":null,"launchId":"\d+","pin":\{"pin":null,.*?\}\};/);
    assert.ok(screenTime.includes(`/*! Screen Time ${stMeta.version} |`) && screenTime.includes('__ytmodScreenTime'));
});

test('compat patch guards TizenTube against missing recurring_actions storage (bundled version)', () => {
    const real = fs.readFileSync(require.resolve('@foxreis/tizentube/dist/userScript.js'), 'utf8');
    const r = scripts.applyCompatPatches(real);
    assert.deepStrictEqual(r.applied, ['recurring-actions-missing']);
    assert.match(r.code, /\{if\(!localStorage\["yt\.leanback\.default::recurring_actions"\]\)return;var [\w$]+=JSON\.parse/);
    // The patched function no longer throws without the entry.
    const vm = require('vm');
    const fn = 'function jo(e){var t=JSON.parse(localStorage["yt.leanback.default::recurring_actions"]),i=1;return t.data}';
    const patched = scripts.applyCompatPatches(fn + ';jo(1)').code;
    assert.doesNotThrow(() => vm.runInNewContext(patched, { localStorage: {}, JSON }));
    assert.throws(() => vm.runInNewContext(fn + ';jo(1)', { localStorage: {}, JSON }));
    // Code without the bug is left alone.
    assert.deepStrictEqual(scripts.applyCompatPatches('var x=1').applied, []);
});

// The launcher page on a TV: like Tizen, a number key reaches the page only
// if the page registered it. Registration also covers YouTube afterwards.
test('launcher: the number keys of the remote are registered and enter the PIN', () => {
    const vm = require('vm');
    const always = new Set([13, 37, 38, 39, 40, 10009]);
    const registered = new Set();
    const elements = {};
    const unlocks = [];
    const changes = [];
    let onKeyDown = null;
    const sandbox = {
        // Frozen, so the splash does not run out and start YouTube.
        setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
        navigator: { language: 'en' },
        document: {
            getElementById: (id) => elements[id] || (elements[id] = { style: {}, blur() {} }),
            addEventListener: (type, fn) => { if (type === 'keydown') onKeyDown = fn; }
        },
        tizen: { tvinputdevice: { registerKey: (name) => registered.add(name) } },
        XMLHttpRequest: class {
            open(method, url) { this.url = url; }
            setRequestHeader() {}
            send(body) {
                let data = { phase: 'idle', moduleSettings: { screentime: { source: 'bundled', version: 'latest' }, custom: [], max: 10, locked: true } };
                if (this.url.endsWith('/api/modules/unlock')) {
                    unlocks.push(JSON.parse(body).pin);
                    data = { modules: data.moduleSettings };
                }
                if (this.url.endsWith('/api/modules')) {
                    changes.push(JSON.parse(body));
                    data = { modules: data.moduleSettings };
                }
                this.status = 200;
                this.responseText = JSON.stringify(data);
                this.onload();
            }
        }
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    for (const f of ['i18n.js', 'pinpad.js', 'app.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../ui', f), 'utf8'), sandbox);
    const press = (keyCode) => {
        if (always.has(keyCode) || registered.has(String(keyCode - 48))) onKeyDown({ keyCode, preventDefault() {} });
    };

    press(40);
    assert.strictEqual(elements.pin.className, 'screen', 'the PIN pad is up');
    for (const d of [1, 2, 3, 4]) press(48 + d);
    assert.deepStrictEqual(unlocks, ['1234']);
    assert.strictEqual(elements.settings.className, 'screen', 'the modules list opened');

    // Math Tube is the second row; its first choice is "Off".
    press(40);
    press(13);
    assert.strictEqual(elements.settingsHeading.textContent, 'Math Tube');
    press(13);
    assert.deepStrictEqual(changes, [{ pin: '1234', 'math-tube': { source: 'off', version: 'latest' } }]);
    for (let d = 0; d <= 9; d++) assert.ok(registered.has(String(d)), `key ${d}`);
});
