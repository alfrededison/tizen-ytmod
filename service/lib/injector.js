'use strict';

// The launch flow, as a small state machine whose steps the TV UI shows:
//
//   devmode  Developer Mode on with Host PC IP 127.0.0.1 (sdbd trusts us)
//   script   userscript resolved (bundled / npm / cache)
//   -- the UI exits itself here --
//   exit     the UI app has closed
//   debug    sdbd "0 debug <app>" relaunched it with a DevTools port
//   devtools connected to the page over the Chrome DevTools Protocol
//   inject   YouTube TV loaded and the userscript ran in it
//
// Modules (Screen Time, Math Tube, custom scripts; see modules.js) are injected into the
// same contexts, before TizenTube. They are extras: one that fails is logged
// and shown in a toast, and never fails the launch.
//
// Window mode (settings.launch 'window') skips the relaunch: the service only
// resolves the scripts, and the UI injects them into a window of its own (see
// ui/ytwindow.js) and reports back here. No DevTools, so no Developer Mode.
//
// Same technique as TizenTube's standalone injector (GPL-3.0), rebuilt on
// sdb-core with the userscript resolved locally instead of from a CDN.

var crypto = require('crypto');
var sdb = require('@tizen-toolbox/sdb-core');
var cdpLib = require('./cdp');
var scripts = require('./scripts');
var modulesLib = require('./modules');

var STEPS = [
    ['devmode', 'Developer Mode (host 127.0.0.1)'],
    ['script', 'Userscript'],
    ['exit', 'Hand over to debug mode'],
    ['debug', 'Relaunch in debug mode'],
    ['devtools', 'Connect to DevTools'],
    ['inject', 'Load YouTube and inject']
];
var WINDOW_STEPS = [STEPS[1], STEPS[5]];

var MAX_LOG = 150;
var STATE_KEY = '__ytmodState';
// What a built-in module writes to the console to have its state fetched at once.
var SYNC_NOW = 'ytmod:sync';

function toastSnippet(message, color) {
    return '(function(m,c){function show(){var d=document.createElement("div");d.textContent=m;' +
        'd.style.cssText="position:fixed;right:48px;bottom:48px;z-index:2147483647;padding:16px 28px;border-radius:12px;' +
        'font:24px/1.3 Roboto,Arial,sans-serif;color:#fff;background:"+c+";box-shadow:0 6px 24px rgba(0,0,0,.5)";' +
        '(document.body||document.documentElement).appendChild(d);setTimeout(function(){if(d.parentNode)d.parentNode.removeChild(d)},6000)}' +
        'if(document.body)show();else document.addEventListener("DOMContentLoaded",show)})(' +
        JSON.stringify(message) + ',' + JSON.stringify(color) + ')';
}

function createInjector(opts) {
    var tv = opts.tv;
    var store = opts.store;
    var modStates = opts.modStates || {};
    var youtubeUrl = opts.youtubeUrl || process.env.TBOX_YT_URL || 'https://www.youtube.com/tv';
    var youtubeOrigin = /^(https?:\/\/[^\/]+)/.exec(youtubeUrl)[1];

    var state = {
        phase: 'idle',      // idle | preparing | handover | debugging | connecting | window | running | error
        steps: [],
        error: null,
        script: null,       // { label, version, from, warning }
        modules: [],        // [{ id, label, loaded, warning }]
        injections: 0,
        devtools: null,     // { host, port }
        updatedAt: Date.now(),
        log: []
    };
    var client = null;
    var script = null;
    var modules = [];       // resolved modules that have code, in injection order
    var launchId = '';
    var windowToken = null; // set while a window-mode launch may report back
    var syncTimers = {};    // module id -> interval
    var fetchers = {};      // module id -> fetches its state
    var devInfo = null;

    function log(msg) {
        var line = { t: new Date().toISOString(), msg: String(msg) };
        state.log.push(line);
        if (state.log.length > MAX_LOG) state.log.shift();
        if (!opts.quiet) console.log('[ytmod] ' + line.msg);
    }

    function setPhase(p) {
        state.phase = p;
        state.updatedAt = Date.now();
    }

    function resetSteps(windowMode) {
        state.steps = (windowMode ? WINDOW_STEPS : STEPS).map(function (s) { return { key: s[0], label: s[1], status: 'pending', detail: null }; });
    }

    function mark(key, status, detail) {
        for (var i = 0; i < state.steps.length; i++) {
            if (state.steps[i].key === key) {
                state.steps[i].status = status;
                if (detail !== undefined) state.steps[i].detail = detail;
            }
        }
        state.updatedAt = Date.now();
    }

    function fail(key, err) {
        var msg = err && err.message ? err.message : String(err);
        mark(key, 'fail', msg);
        state.error = msg;
        setPhase('error');
        log('Failed at "' + key + '": ' + msg);
        if (err && err.output) log('  output: ' + String(err.output).trim());
    }

    function closeClient() {
        stopSync();
        if (client) {
            var c = client;
            client = null;
            c.removeAllListeners();
            c.close();
        }
    }

    function checkDevMode() {
        return sdb.getDevInfo(opts.devInfo).then(function (info) {
            devInfo = info;
            if (!info.devModeEnabled || !info.hostIsLocal) {
                throw new Error('Developer Mode must be ON with Host PC IP 127.0.0.1 (currently: ' +
                    (info.devModeEnabled ? 'host ' + (info.hostIp || 'unset') : 'off') + '). Apps → 12345, then restart the TV.');
            }
            mark('devmode', 'ok', 'host ' + info.hostIp);
        }, function (err) {
            throw new Error('Cannot read the TV settings: ' + err.message);
        }).catch(function (err) {
            fail('devmode', err);
            throw err;
        });
    }

    // Step 1-2, while the UI is still on screen so errors are visible there.
    // windowMode: only the scripts; windowLaunch() then has what the UI needs.
    function prepare(windowMode) {
        if (state.phase === 'preparing' || state.phase === 'handover' || state.phase === 'debugging' || state.phase === 'connecting') {
            return Promise.reject(Object.assign(new Error('Already starting (' + state.phase + ')'), { status: 409 }));
        }
        closeClient();
        windowToken = null;
        resetSteps(windowMode);
        state.error = null;
        state.injections = 0;
        state.devtools = null;
        setPhase('preparing');
        log('Starting YouTube mod' + (windowMode ? ' in the app\'s own window' : ''));

        return (windowMode ? Promise.resolve() : checkDevMode()).then(function () {
            return scripts.resolveScript(store.get(), { bundledDir: opts.bundledDir, cacheDir: store.cacheDir, log: log }).catch(function (err) {
                fail('script', err);
                throw err;
            });
        }).then(function (s) {
            script = s;
            state.script = { label: s.label, version: s.version, from: s.from, warning: s.warning || null, size: s.code.length };
            mark('script', 'ok', s.label);
            if (s.warning) log('Warning: ' + s.warning);
            if (s.patches && s.patches.length) log('Compatibility patches: ' + s.patches.join(', '));
            log('Using ' + s.label + ' (' + Math.round(s.code.length / 1024) + ' KB)');
            var ctx = { bundledDir: opts.bundledDir, cacheDir: store.cacheDir, log: log };
            return modulesLib.resolveModules(store.get().modules, ctx).catch(function (err) {
                log('Modules could not be resolved: ' + err.message);
                return [];
            });
        }).then(function (list) {
            modules = list.filter(function (m) { return m.code; });
            state.modules = list.map(function (m) { return { id: m.id, label: m.label, loaded: !!m.code, warning: m.warning || null }; });
            for (var i = 0; i < list.length; i++) {
                if (list[i].warning) log('Warning: ' + list[i].warning);
                if (list[i].code) log('Module: ' + list[i].label + ' (' + Math.round(list[i].code.length / 1024) + ' KB)');
            }
            mark('script', 'ok', [script.label].concat(modules.map(function (m) { return m.label; })).join(' + '));
            launchId = String(Date.now());
            if (windowMode) windowToken = crypto.randomBytes(16).toString('hex');
            setPhase(windowMode ? 'window' : 'handover');
            return state;
        }).catch(function (err) {
            // Anything not already recorded by fail() above: without this the
            // phase would stay "preparing" and refuse every later launch.
            if (state.phase === 'preparing') fail('script', err);
            throw err;
        });
    }

    // Steps 3-6, after the UI answered and is closing itself.
    function launchDebug() {
        var appId = tv.uiAppId();
        var major = Number(String(tv.platformVersion() || '0').split('.')[0]);
        return tv.waitUntilClosed(appId, opts.exitTimeoutMs || 10000).then(function (closed) {
            mark('exit', closed ? 'ok' : 'skip', closed ? null : 'app still running; continuing');
            setPhase('debugging');
            log('Relaunching ' + appId + ' in debug mode');
            return sdb.debug(appId, { tizen3: major === 3, port: opts.sdb && opts.sdb.port, host: opts.sdb && opts.sdb.host }).catch(function (err) {
                fail('debug', err);
                throw err;
            });
        }).then(function (res) {
            mark('debug', 'ok', 'DevTools port ' + res.port);
            setPhase('connecting');
            var hosts = ['127.0.0.1'];
            if (devInfo && devInfo.ip) hosts.push(devInfo.ip);
            return cdpLib.findTarget(hosts, res.port, { timeoutMs: opts.devtoolsTimeoutMs || 20000 }).then(function (found) {
                state.devtools = { host: found.host, port: found.port };
                client = new cdpLib.CdpClient(found.wsUrl);
                return client.connect();
            }).catch(function (err) {
                fail('devtools', err);
                throw err;
            });
        }).then(function () {
            mark('devtools', 'ok', state.devtools.host + ':' + state.devtools.port);
            log('DevTools connected (' + state.devtools.host + ':' + state.devtools.port + ')');
            attach(client);
            return client.send('Runtime.enable').then(function () {
                return client.send('Page.enable');
            }).then(function () {
                return client.send('Page.setBypassCSP', { enabled: true }).catch(function (err) {
                    log('Page.setBypassCSP not available: ' + err.message);
                });
            }).then(function () {
                log('Opening ' + youtubeUrl);
                return client.send('Page.navigate', { url: youtubeUrl });
            }).catch(function (err) {
                fail('inject', err);
                throw err;
            });
        }).catch(function (err) {
            // The UI is gone (or is the bare debug instance): bring it back so the
            // status screen shows what went wrong.
            if (state.phase === 'error') tv.launch(tv.uiAppId()).catch(function () { });
            throw err;
        });
    }

    function attach(c) {
        var exceptions = 0;
        c.on('Runtime.executionContextCreated', function (p) {
            var ctx = p && p.context;
            if (!ctx || ctx.origin !== youtubeOrigin) return;
            if (ctx.auxData && ctx.auxData.isDefault === false) return;
            // CDP runs these in the order they are sent: modules first.
            for (var i = 0; i < modules.length; i++) injectModule(c, ctx.id, modules[i]);
            inject(c, ctx.id);
        });
        c.on('Runtime.exceptionThrown', function (p) {
            if (exceptions++ >= 5) return;
            var d = p && p.exceptionDetails;
            var text = d ? ((d.exception && d.exception.description) || d.text || 'error') : 'error';
            var where = d && d.url ? ' (' + String(d.url).slice(0, 80) + ':' + ((d.lineNumber || 0) + 1) + ')' : '';
            log('Page error: ' + String(text).split('\n')[0].slice(0, 160) + where);
        });
        c.on('Runtime.consoleAPICalled', function (p) {
            if (client !== c || !p || !p.args || !p.args[0] || p.args[0].value !== SYNC_NOW) return;
            for (var id in fetchers) fetchers[id]();
        });
        c.on('Page.frameNavigated', function (p) {
            var f = p && p.frame;
            if (f && !f.parentId) log('Page: ' + String(f.url).slice(0, 120));
        });
        c.on('Inspector.detached', function (p) { log('DevTools detached: ' + (p && p.reason)); });
        c.on('Inspector.targetCrashed', function () { log('The page crashed'); });
        c.on('close', function () {
            if (client !== c) return;
            client = null;
            stopSync();
            log('YouTube closed (DevTools disconnected)');
            if (state.phase === 'running' || state.phase === 'connecting') setPhase('idle');
        });
    }

    // TizenTube's modules expect document.body to exist when they load (some
    // call MutationObserver.observe(document.body) at top level), but a new
    // context is created before the body is parsed. So a script is wrapped:
    // it runs as soon as <body> exists (or at once, with waitBody false), and
    // records success or the error in window.<key>, which is polled here.
    function wrapScript(code, key, waitBody) {
        var v = 'window.' + (key || STATE_KEY);
        return '(function(){' +
            'if(' + v + ')return "already";' +
            v + '={status:"waiting"};' +
            'function run(){' + v + '={status:"running"};' +
            'try{(function(){\n' + code + '\n}).call(window);' + v + '={status:"ok"};}' +
            'catch(e){' + v + '={status:"error",error:String(e&&(e.stack||e.message)||e)};}}' +
            (waitBody === false ? 'run();' : 'if(document.body)run();else{var t=setInterval(function(){if(document.body){clearInterval(t);run();}},5);}') +
            'return "scheduled";})()';
    }

    function pollResult(c, contextId, deadline, key) {
        var v = 'window.' + (key || STATE_KEY);
        return c.send('Runtime.evaluate', { expression: v + '?JSON.stringify(' + v + '):null', contextId: contextId, returnByValue: true }).then(function (res) {
            var value = res && res.result && res.result.value;
            var parsed = null;
            try { parsed = value ? JSON.parse(value) : null; } catch (e) { /* keep polling */ }
            if (parsed && (parsed.status === 'ok' || parsed.status === 'error')) return parsed;
            if (Date.now() > deadline) return { status: 'error', error: 'The page never got a <body> (still ' + (parsed ? parsed.status : 'unknown') + ' after 30 s)' };
            return new Promise(function (r) { setTimeout(r, 150); }).then(function () { return pollResult(c, contextId, deadline, key); });
        });
    }

    // JSON is not quite a subset of old JavaScript: these two separators end
    // a line inside a string literal.
    function jsLiteral(value) {
        return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    }

    // What a built-in module gets from us: its state as last saved here (it
    // also keeps a copy in localStorage and uses the newer one), the parent PIN
    // as last set in any module with the wrong tries so far, and an id that
    // changes on every launch, so a reload inside YouTube continues a session.
    function hostInfo(id) {
        var host = { api: 1, seed: modStates[id] ? modStates[id].get() : null, launchId: launchId };
        if (opts.parentPin) host.pin = opts.parentPin.record();
        var clock = opts.moduleClock;
        if (clock) { host.clockScale = clock.scale; host.clockBase = clock.base; }
        return host;
    }

    function moduleKey(m) { return STATE_KEY + '_' + m.id.replace(/\W/g, '_'); }

    // The built-in ones must see every key before YouTube does, so they do
    // not wait for <body>; they handle a missing document themselves.
    function wrapModule(m) { return wrapScript(m.code, moduleKey(m), !modulesLib.builtIn(m.id)); }

    // ---- outcomes, the same for both ways of injecting ----

    function moduleThrew(m, error) { log('Module ' + m.label + ' threw: ' + String(error).split('\n')[0]); }

    function moduleFailedToast(m) { return toastSnippet('YT Mod: ' + m.label + ' failed', '#b8352e'); }

    function scriptThrew(error) {
        var lines = String(error).split('\n');
        fail('inject', new Error('Userscript threw: ' + lines[0]));
        if (lines.length > 1) log('  at ' + lines.slice(1, 4).map(function (l) { return l.trim(); }).join(' | '));
    }

    function scriptFailedToast() { return toastSnippet('YT Mod: ' + script.label + ' failed — open YT Mod again for details', '#b8352e'); }

    function injected() {
        state.injections++;
        mark('inject', 'ok', script.label + (state.injections > 1 ? ' (x' + state.injections + ')' : ''));
        setPhase('running');
    }

    function startToast() {
        var warnings = script.warning ? [script.warning] : [];
        var labels = [script.label];
        for (var i = 0; i < state.modules.length; i++) {
            if (state.modules[i].loaded) labels.push(state.modules[i].label);
            if (state.modules[i].warning) warnings.push(state.modules[i].warning);
        }
        var msg = 'YT Mod: ' + labels.join(' + ') + (warnings.length ? ' — ' + warnings.join(' — ') : '');
        return toastSnippet(msg, warnings.length ? '#9a6b00' : '#1f6f4a');
    }

    function saveState(builtIn, json) {
        if (modStates[builtIn.id].save(json)) return true;
        log(builtIn.name + ' sent a state that could not be stored');
        return false;
    }

    // ---- window mode: the UI injects ----

    // What the UI needs to open YouTube itself, after prepare(true). The hosts
    // carry the modules' saved states, PIN hash included, as they do over
    // DevTools: for the injected page only.
    function windowLaunch() {
        return {
            token: windowToken,
            url: youtubeUrl,
            // In this order: modules first. required: if it fails at once, the
            // window is not used: a page without Screen Time has no limits, and
            // one without Math Tube no questions.
            scripts: modules.map(function (m) {
                var out = { id: m.id, key: moduleKey(m), code: wrapModule(m), failToast: moduleFailedToast(m), required: false };
                var builtIn = modulesLib.builtIn(m.id);
                if (!builtIn) return out;
                out.required = true;
                out.hostName = builtIn.host;
                out.host = hostInfo(m.id);
                out.api = builtIn.api;
                return out;
            }).concat({ id: 'tizentube', key: STATE_KEY, code: wrapScript(script.code), failToast: scriptFailedToast(), required: true }),
            toast: startToast()
        };
    }

    function requireWindowToken(token) {
        if (windowToken && token === windowToken) return;
        throw Object.assign(new Error('Not the current launch'), { status: 409 });
    }

    // One per page the UI wrote. body.results: { <script id>: error or null };
    // body.error: the window could not be opened at all.
    function windowResult(body) {
        requireWindowToken(body.token);
        if (body.error) return fail('inject', new Error('Own window: ' + String(body.error).slice(0, 500)));
        var results = body.results || {};
        modules.forEach(function (m) {
            if (results[m.id]) moduleThrew(m, results[m.id]);
            else log('Loaded module ' + m.label);
        });
        if (results.tizentube) return scriptThrew(results.tizentube);
        injected();
        log('Injected ' + script.label + ' in the app\'s own window');
    }

    // The state of the built-in module body.id, fetched from the page by the UI.
    function windowState(body) {
        requireWindowToken(body.token);
        var builtIn = modulesLib.builtIn(body.id);
        if (!builtIn || !modStates[builtIn.id]) throw Object.assign(new Error('No such module'), { status: 400 });
        if (!saveState(builtIn, body.state)) throw Object.assign(new Error('Unusable state'), { status: 400 });
    }

    function injectModule(c, contextId, m) {
        var builtIn = modulesLib.builtIn(m.id);
        var expression = (builtIn ? 'window.' + builtIn.host + '=' + jsLiteral(hostInfo(m.id)) + ';' : '') + wrapModule(m);
        c.send('Runtime.evaluate', { expression: expression, contextId: contextId, silent: false }).then(function (res) {
            if (res.exceptionDetails) {
                var d = res.exceptionDetails;
                return { status: 'error', error: (d.exception && d.exception.description) || d.text || 'unknown error' };
            }
            return pollResult(c, contextId, Date.now() + 30000, moduleKey(m));
        }).then(function (outcome) {
            if (outcome.status === 'error') {
                moduleThrew(m, outcome.error);
                return c.send('Runtime.evaluate', { expression: moduleFailedToast(m), contextId: contextId });
            }
            log('Loaded module ' + m.label);
            if (builtIn) startSync(c, contextId, builtIn);
        }).catch(function (err) {
            if (/context|closed/i.test(err.message)) return;
            log('Module ' + m.label + ' could not be injected: ' + err.message);
        });
    }

    // Fetches a built-in module's state every few seconds if it changed, or when
    // the module asks for it, and stores it, so limits and usage outlive the
    // page's own storage.
    function startSync(c, contextId, builtIn) {
        clearInterval(syncTimers[builtIn.id]);
        if (!modStates[builtIn.id]) return;
        var api = 'window.' + builtIn.api;
        fetchers[builtIn.id] = function () {
            if (client !== c) return stopSync();
            c.send('Runtime.evaluate', { expression: api + '?' + api + '.takeDirty():null', contextId: contextId, returnByValue: true }).then(function (res) {
                var value = res && res.result && res.result.value;
                if (typeof value === 'string') saveState(builtIn, value);
            }, function () { /* the context is gone; the next one restarts this */ });
        };
        syncTimers[builtIn.id] = setInterval(fetchers[builtIn.id], opts.syncMs || 5000);
    }

    function stopSync() {
        for (var id in syncTimers) clearInterval(syncTimers[id]);
        syncTimers = {};
        fetchers = {};
    }

    function inject(c, contextId) {
        var started = Date.now();
        c.send('Runtime.evaluate', { expression: wrapScript(script.code), contextId: contextId, silent: false }).then(function (res) {
            if (res.exceptionDetails) {
                var d = res.exceptionDetails;
                return { status: 'error', error: (d.exception && d.exception.description) || d.text || 'unknown error' };
            }
            return pollResult(c, contextId, Date.now() + 30000);
        }).then(function (outcome) {
            if (outcome.status === 'error') {
                scriptThrew(outcome.error);
                return c.send('Runtime.evaluate', { expression: scriptFailedToast(), contextId: contextId });
            }
            injected();
            log('Injected ' + script.label + ' in ' + (Date.now() - started) + ' ms');
            if (state.injections === 1) {
                return c.send('Runtime.evaluate', { expression: startToast(), contextId: contextId });
            }
        }).catch(function (err) {
            // A navigation can destroy the context mid-poll; the next context retries.
            if (/context/i.test(err.message)) return log('Context went away before the script finished (' + err.message + ')');
            fail('inject', err);
        });
    }

    function reset() {
        closeClient();
        windowToken = null;
        resetSteps();
        state.error = null;
        setPhase('idle');
        log('Reset');
    }

    resetSteps();

    return {
        state: state,
        log: log,
        prepare: prepare,
        launchDebug: launchDebug,
        windowLaunch: windowLaunch,
        windowResult: windowResult,
        windowState: windowState,
        reset: reset,
        snapshot: function () {
            return JSON.parse(JSON.stringify(state));
        }
    };
}

module.exports = { createInjector: createInjector, STEPS: STEPS, toastSnippet: toastSnippet };
