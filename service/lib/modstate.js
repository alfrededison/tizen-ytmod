'use strict';

// The service's copy of what the built-in modules save (limits, usage): it only
// stores what the page hands over and gives it back on the next launch. And the
// parent PIN, which the launcher asks for so that it cannot be used to switch the
// modules off.

var fs = require('fs');
var path = require('path');
var base = require('../../modules/shared/base').base;
var modulesLib = require('./modules');

var MAX_BYTES = 64 * 1024;

// Write beside it, then rename: a power cut never leaves half a file.
function writeFile(file, text) {
    if (!file) return;
    try {
        fs.writeFileSync(file + '.tmp', text);
        fs.renameSync(file + '.tmp', file);
    } catch (e) { /* kept in memory for this run */ }
}

// The object in a JSON file, or null.
function readObject(file) {
    if (!file || !fs.existsSync(file)) return null;
    try {
        var parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (e) { return null; }
}

// id: the module's
function createModState(dataDir, id) {
    var file = dataDir ? path.join(dataDir, id + '-state.json') : null;
    var memory;             // undefined until read

    // null: nothing, or nothing readable; the module starts without a seed.
    function get() {
        if (memory === undefined) memory = readObject(file);
        return memory;
    }

    // json: what the page's takeDirty() returned. Returns false if it was not
    // usable, so a broken page cannot wipe the stored state.
    function save(json) {
        if (typeof json !== 'string' || json.length > MAX_BYTES) return false;
        var parsed;
        try { parsed = JSON.parse(json); } catch (e) { return false; }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
        memory = parsed;
        writeFile(file, json);
        return true;
    }

    return { get: get, save: save };
}

// { <id>: the state of that built-in module }
function createModStates(dataDir) {
    var all = {};
    modulesLib.BUILT_IN.forEach(function (mod) { all[mod.id] = createModState(dataDir, mod.id); });
    return all;
}

// The one parent PIN: the latest of our own, which the launcher set, and the
// modules' copies; the same for the wrong tries. See modules/shared/base.js.
// now: default Date.now
function createParentPin(modStates, dataDir, now) {
    now = now || Date.now;
    // In a file of its own: the state files are the page's. Kept on disk also so
    // that restarting the service gives no new tries.
    var file = dataDir ? path.join(dataDir, 'pin.json') : null;
    var own = readObject(file);

    // What the modules get at the next start, as host.pin.
    function record() {
        return base.latestPin(modulesLib.BUILT_IN.map(function (mod) { return modStates[mod.id] && modStates[mod.id].get(); }).concat([own]));
    }

    function pins() {
        var r = record();
        return base.pins(r, function () {
            own = r;
            writeFile(file, JSON.stringify(own));
        });
    }

    // { ok: true } or { ok: false, status, error, and triesLeft or lockedSec for
    // the launcher, which says it in the TV's language }
    function verify(pin) {
        var p = pins();
        if (!p.has()) return { ok: true };
        var result = p.check(pin, now());
        if (result.ok) return result;
        if (result.lockedSec) return { ok: false, status: 429, lockedSec: result.lockedSec, error: 'Too many wrong PINs. Try again in ' + result.lockedSec + ' s.' };
        return { ok: false, status: 403, triesLeft: result.triesLeft, error: 'Wrong PIN. ' + result.triesLeft + ' tries left.' };
    }

    // Returns false if it is not a PIN. The caller has checked the old one.
    function set(pin) {
        if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) return false;
        pins().set(pin, now());
        return true;
    }

    return { record: record, has: function () { return pins().has(); }, verify: verify, set: set };
}

// Window mode hands the modules' states, PIN hash included, to the launcher over
// the local API, which other apps on the TV can reach too. So once there is a
// PIN, only the launcher that is known by its key gets them. Known is who knew
// the PIN: entered it (pair), or set it (remember). Without a PIN there is
// nothing to keep secret, and nobody is remembered: whoever asked last then may
// be another app.
function createLauncherKey(dataDir, parentPin) {
    var file = dataDir ? path.join(dataDir, 'launcher-key.json') : null;    // only a hash of the key
    var known = readObject(file);

    function isKey(key) { return typeof key === 'string' && /^[0-9a-f]{32}$/.test(key); }

    function remember(key) {
        if (!isKey(key)) return;
        known = { hash: base.sha256(key) };
        writeFile(file, JSON.stringify(known));
    }

    function knows(key) {
        if (!parentPin.has()) return true;
        return isKey(key) && !!known && known.hash === base.sha256(key);
    }

    // Same answers as parentPin.verify().
    function pair(key, pin) {
        if (!isKey(key)) return { ok: false, status: 400, error: 'Not a launcher key' };
        var r = parentPin.verify(pin);
        if (r.ok && parentPin.has()) remember(key);
        return r;
    }

    return { knows: knows, pair: pair, remember: remember };
}

module.exports = { createModState: createModState, createModStates: createModStates, createParentPin: createParentPin, createLauncherKey: createLauncherKey };
