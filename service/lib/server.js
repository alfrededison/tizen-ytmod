'use strict';

// Local API for the YouTube mod's own TV UI. Listens on 127.0.0.1 only and
// ignores requests from web pages (http/https Origin), so only the packaged
// UI can drive it.
//
// The module routes (/api/modules*) also ask for the parent PIN once there is
// one: otherwise the launcher would be the way around it.

var http = require('http');
var scripts = require('./scripts');
var modulesLib = require('./modules');
var modstate = require('./modstate');

var VERSION = '0.4.0';

function isLocalApp(req) {
    var a = req.socket.remoteAddress;
    if (a !== '127.0.0.1' && a !== '::1' && a !== '::ffff:127.0.0.1') return false;
    var origin = req.headers.origin;
    return !origin || !/^https?:\/\//i.test(origin);
}

function createServer(opts) {
    var injector = opts.injector;
    var store = opts.store;
    var tv = opts.tv;
    var parentPin = opts.parentPin || modstate.createParentPin(modstate.createModStates(null));
    var launcherKey = opts.launcherKey || modstate.createLauncherKey(null, parentPin);
    var windowKey = null;       // the launcher's of the current window-mode launch
    var port = opts.port === undefined ? 8094 : opts.port;

    function send(res, status, body) {
        res.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify(body));
    }

    function readJson(req, maxBytes) {
        return new Promise(function (resolve, reject) {
            var s = '';
            req.setEncoding('utf8');
            req.on('data', function (c) {
                s += c;
                if (s.length > (maxBytes || 16384)) { reject(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); }
            });
            req.on('end', function () {
                if (!s) return resolve({});
                try { resolve(JSON.parse(s)); } catch (e) { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
            });
            req.on('error', reject);
        });
    }

    function fail(status, message, code) {
        var e = new Error(message);
        e.status = status;
        if (code) e.code = code;
        return e;
    }

    // The bundled copies are part of the installed package: their versions cannot
    // change while the service runs, and /api/state is polled every second.
    var bundledVersions = {};
    function bundledVersion(id) {
        if (bundledVersions[id] === undefined) {
            var b = null;
            try { b = modulesLib.readBundled(id, opts.bundledDir); } catch (e) { /* shown as "no bundled copy" */ }
            bundledVersions[id] = b ? b.version : null;
        }
        return bundledVersions[id];
    }

    // What the launcher shows; never the PIN hash.
    function modulesView() {
        var m = store.get().modules;
        var view = {
            custom: m.custom.map(function (e) { return { id: e.id, url: e.url, name: modulesLib.displayName(e.url), enabled: e.enabled }; }),
            max: modulesLib.MAX_CUSTOM,
            locked: parentPin.has()
        };
        modulesLib.BUILT_IN.forEach(function (mod) {
            view[mod.id] = { source: m[mod.id].source, version: m[mod.id].version, bundled: bundledVersion(mod.id) };
        });
        return view;
    }

    function requirePin(body) {
        checkPin(parentPin.verify(body && body.pin));
    }

    function requireKnown(key) {
        if (!launcherKey.knows(key)) throw fail(403, 'Enter the parent PIN to open YouTube in the app\'s own window', 'key');
    }

    // r: the answer of parentPin.verify()
    function checkPin(r) {
        if (r.ok) return;
        var e = fail(r.status, r.error, r.status === 400 ? null : 'pin');
        e.triesLeft = r.triesLeft;
        e.lockedSec = r.lockedSec;
        throw e;
    }

    function copyModules() {
        return JSON.parse(JSON.stringify(store.get().modules));
    }

    function changeModules(body) {
        var m = copyModules();
        modulesLib.BUILT_IN.forEach(function (mod) { if (body[mod.id]) m[mod.id] = body[mod.id]; });
        if (body.custom) {
            var index = -1;
            for (var i = 0; i < m.custom.length; i++) if (m.custom[i].id === body.custom.id) index = i;
            if (index === -1) throw fail(404, 'No such module');
            if (body.custom.remove) {
                m.custom.splice(index, 1);
                modulesLib.forgetCustom(store.cacheDir, body.custom.id);
            } else {
                m.custom[index].enabled = body.custom.enabled !== false;
            }
        }
        store.set({ modules: m });
        injector.log('Modules: ' + modulesLib.BUILT_IN.map(function (mod) {
            var saved = store.get().modules[mod.id];
            return mod.name + ' ' + (saved.source === 'off' ? 'off' : saved.source + ' ' + saved.version);
        }).join(', ') + ', ' + store.get().modules.custom.length + ' custom');
        return { modules: modulesView() };
    }

    // The file is fetched before it is added, so a typo shows up here and not
    // as a silently skipped module at the next launch.
    function addModule(body) {
        var url = modulesLib.validateUrl(body.url);
        var m = copyModules();
        var id = modulesLib.customId(url);
        for (var i = 0; i < m.custom.length; i++) if (m.custom[i].id === id) throw fail(409, 'That module is already in the list');
        if (m.custom.length >= modulesLib.MAX_CUSTOM) throw fail(400, 'No room for more than ' + modulesLib.MAX_CUSTOM + ' modules');
        return modulesLib.fetchCustom(url, { cacheDir: store.cacheDir, log: injector.log }).then(function (code) {
            m.custom.push({ id: id, url: url, enabled: true });
            store.set({ modules: m });
            injector.log('Module added: ' + url + ' (' + Math.round(code.length / 1024) + ' KB)');
            return { modules: modulesView() };
        }, function (err) {
            throw fail(502, 'Could not load that address: ' + err.message);
        });
    }

    function stateBody() {
        var s = injector.snapshot();
        s.version = VERSION;
        s.settings = store.get();
        s.moduleSettings = modulesView();
        s.persistent = !!store.dataDir;
        s.platformVersion = tv.platformVersion();
        s.appId = tv.uiAppId();
        return s;
    }

    function handle(req, res) {
        var urlPath = req.url.split('?')[0];
        if (req.method === 'OPTIONS') {
            res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
            return res.end();
        }
        if (!isLocalApp(req)) {
            req.resume();
            return send(res, 403, { error: 'Only the YT Mod app can use this API' });
        }

        var p;
        if (req.method === 'GET' && urlPath === '/api/state') {
            p = Promise.resolve(stateBody());
        } else if (req.method === 'POST' && urlPath === '/api/launch') {
            p = readJson(req).then(function (body) {
                // body.debug: window mode did not work out, use the other way.
                if (store.get().launch === 'window' && !body.debug) {
                    requireKnown(body.key);
                    return injector.prepare(true).then(function () {
                        // Again: a PIN may have been set meanwhile.
                        try { requireKnown(body.key); } catch (e) { injector.reset(); throw e; }
                        windowKey = body.key;
                        return { ok: true, exit: false, window: injector.windowLaunch() };
                    });
                }
                // Answer as soon as the checks pass so the UI can exit; the debug
                // relaunch needs the UI to be gone.
                return injector.prepare().then(function () {
                    setTimeout(function () {
                        injector.launchDebug().catch(function () { /* recorded in state */ });
                    }, 0);
                    return { ok: true, exit: true, state: stateBody() };
                });
            });
        } else if (req.method === 'POST' && urlPath === '/api/window/pair') {
            p = readJson(req).then(function (body) {
                checkPin(launcherKey.pair(body.key, body.pin));
                return { ok: true };
            });
        } else if (req.method === 'POST' && urlPath === '/api/window/result') {
            p = readJson(req).then(function (body) {
                injector.windowResult(body);
                return { ok: true };
            });
        } else if (req.method === 'POST' && urlPath === '/api/window/state') {
            // The state is JSON inside JSON, so its quotes take two characters.
            p = readJson(req, 160 * 1024).then(function (body) {
                // A launch from before there was a PIN may be another app's.
                requireKnown(windowKey);
                var hadPin = parentPin.has();
                injector.windowState(body);
                // Just set in the window this launcher opened.
                if (!hadPin && parentPin.has()) launcherKey.remember(windowKey);
                return { ok: true };
            });
        } else if (req.method === 'POST' && urlPath === '/api/reset') {
            injector.reset();
            p = Promise.resolve(stateBody());
        } else if (req.method === 'GET' && urlPath === '/api/versions') {
            var bundled = null;
            try { bundled = scripts.readBundled(opts.bundledDir).version; } catch (e) { /* none */ }
            p = scripts.listVersions({ log: injector.log }).then(function (v) {
                return { bundled: bundled, latest: v.latest, versions: v.versions, error: null };
            }, function (err) {
                return { bundled: bundled, latest: null, versions: [], error: err.message };
            });
        } else if (req.method === 'POST' && urlPath === '/api/settings') {
            p = readJson(req).then(function (body) {
                // Not the modules: they have their own, PIN-checked routes.
                var saved = store.set({ source: body.source, version: body.version, launch: body.launch });
                injector.log('Settings: ' + (saved.source === 'npm' ? 'npm ' + saved.version : 'bundled') + ', opens in ' + (saved.launch === 'window' ? 'its own window' : 'debug mode'));
                return { settings: saved };
            });
        } else if (req.method === 'GET' && urlPath === '/api/modules/versions') {
            // ?id=<built-in module>
            var wanted = modulesLib.builtIn((/[?&]id=([\w-]+)/.exec(req.url) || [])[1]);
            if (!wanted) return send(res, 404, { error: 'No such module' });
            p = modulesLib.listVersions(wanted.id, { log: injector.log }).then(function (v) {
                return { bundled: bundledVersion(wanted.id), latest: v.latest, versions: v.versions, error: null };
            }, function (err) {
                return { bundled: bundledVersion(wanted.id), latest: null, versions: [], error: err.message };
            });
        } else if (req.method === 'POST' && urlPath === '/api/modules/unlock') {
            p = readJson(req).then(function (body) {
                requirePin(body);
                return { ok: true, modules: modulesView() };
            });
        } else if (req.method === 'POST' && urlPath === '/api/modules/pin') {
            // { pin: the one until now, newPin, key: the launcher's }
            p = readJson(req).then(function (body) {
                requirePin(body);
                if (!parentPin.set(body.newPin)) throw fail(400, 'A PIN has 4 digits');
                launcherKey.remember(body.key);
                injector.log('Parent PIN set');
                return { modules: modulesView() };
            });
        } else if (req.method === 'POST' && urlPath === '/api/modules/add') {
            p = readJson(req).then(function (body) {
                requirePin(body);
                return addModule(body);
            });
        } else if (req.method === 'POST' && urlPath === '/api/modules') {
            p = readJson(req).then(function (body) {
                requirePin(body);
                return changeModules(body);
            });
        } else {
            req.resume();
            return send(res, 404, { error: 'Not found' });
        }

        p.then(function (body) { send(res, 200, body); }, function (err) {
            send(res, err.status || 500, { error: err.message, code: err.code || null, triesLeft: err.triesLeft, lockedSec: err.lockedSec, state: stateBody() });
        });
    }

    var server = http.createServer(function (req, res) {
        try { handle(req, res); } catch (err) {
            try { send(res, 500, { error: err.message }); } catch (e) { /* ignore */ }
        }
    });

    return {
        server: server,
        listen: function (host, cb) {
            server.on('error', function (err) {
                injector.log('Server error: ' + err.message);
            });
            server.listen(port, host || '127.0.0.1', function () {
                injector.log('YT Mod service v' + VERSION + ' listening on port ' + server.address().port);
                if (cb) cb(server.address().port);
            });
            return server;
        },
        close: function (cb) { server.close(cb); }
    };
}

module.exports = { createServer: createServer, VERSION: VERSION };
