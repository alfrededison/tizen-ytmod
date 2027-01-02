'use strict';

// Settings and the userscript cache live in the app's private data folder
// (<apps_rw>/<pkgId>/data, same place the Installer keeps its certificate).
// Without a writable folder everything still works, just not persisted.

var fs = require('fs');
var path = require('path');
var modulesLib = require('./modules');

// source/version: where TizenTube comes from. modules: what else is injected
// (see modules.js); the built-in ones are on unless a parent turns them off,
// and do nothing until a parent sets them up inside YouTube.
// launch: how YouTube is opened, 'debug' (relaunch over DevTools) or 'window'
// (in a window of the app itself; see ui/ytwindow.js).
var DEFAULTS = {
    source: 'bundled',
    version: 'latest',
    launch: 'debug',
    modules: { custom: [] }
};
modulesLib.BUILT_IN.forEach(function (mod) { DEFAULTS.modules[mod.id] = { source: 'bundled', version: 'latest' }; });

function isVersion(v) {
    return typeof v === 'string' && (v === 'latest' || /^\d+\.\d+\.\d+$/.test(v));
}

function sanitizeModules(m) {
    var out = { custom: [] };
    modulesLib.BUILT_IN.forEach(function (mod) {
        var wanted = m && m[mod.id];
        var setting = out[mod.id] = { source: DEFAULTS.modules[mod.id].source, version: DEFAULTS.modules[mod.id].version };
        if (wanted && (wanted.source === 'off' || wanted.source === 'bundled' || wanted.source === 'github')) setting.source = wanted.source;
        if (wanted && isVersion(wanted.version)) setting.version = wanted.version;
    });
    var custom = m && Array.isArray(m.custom) ? m.custom : [];
    var seen = {};
    for (var i = 0; i < custom.length && out.custom.length < modulesLib.MAX_CUSTOM; i++) {
        var url;
        try { url = modulesLib.validateUrl(custom[i] && custom[i].url); } catch (e) { continue; }
        var id = modulesLib.customId(url);
        if (seen[id]) continue;
        seen[id] = true;
        out.custom.push({ id: id, url: url, enabled: custom[i].enabled !== false });
    }
    return out;
}

function findDataDir(packageId) {
    var candidates = process.env.TBOX_DATA_DIR ? [process.env.TBOX_DATA_DIR] : (packageId ? [
        '/home/owner/apps_rw/' + packageId + '/data',
        '/opt/usr/home/owner/apps_rw/' + packageId + '/data'
    ] : []);
    for (var i = 0; i < candidates.length; i++) {
        var dir = candidates[i];
        try {
            if (!fs.existsSync(dir)) continue;
            var probe = path.join(dir, '.probe');
            fs.writeFileSync(probe, '');
            fs.unlinkSync(probe);
            return dir;
        } catch (e) { /* try next */ }
    }
    return null;
}

function createStore(dataDir) {
    var memory = null;
    var file = dataDir ? path.join(dataDir, 'settings.json') : null;

    function sanitize(s) {
        var out = { source: DEFAULTS.source, version: DEFAULTS.version, launch: DEFAULTS.launch, modules: sanitizeModules(s && s.modules) };
        if (s && (s.source === 'bundled' || s.source === 'npm')) out.source = s.source;
        if (s && isVersion(s.version)) out.version = s.version;
        if (s && (s.launch === 'debug' || s.launch === 'window')) out.launch = s.launch;
        return out;
    }

    return {
        dataDir: dataDir,
        cacheDir: dataDir ? path.join(dataDir, 'userscripts') : null,
        get: function () {
            if (memory) return memory;
            if (file && fs.existsSync(file)) {
                try { memory = sanitize(JSON.parse(fs.readFileSync(file, 'utf8'))); return memory; } catch (e) { /* reset */ }
            }
            memory = sanitize(null);
            return memory;
        },
        // Changes the parts that are given and keeps the rest, so the
        // TizenTube source and the modules can be saved independently.
        set: function (s) {
            s = s || {};
            var cur = this.get();
            memory = sanitize({
                source: s.source !== undefined ? s.source : cur.source,
                version: s.version !== undefined ? s.version : cur.version,
                launch: s.launch !== undefined ? s.launch : cur.launch,
                modules: s.modules !== undefined ? s.modules : cur.modules
            });
            if (file) {
                try { fs.writeFileSync(file, JSON.stringify(memory, null, 2)); } catch (e) { /* not persisted */ }
            }
            return memory;
        }
    };
}

module.exports = { createStore: createStore, findDataDir: findDataDir, DEFAULTS: DEFAULTS };
