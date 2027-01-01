'use strict';

// The service's copy of a built-in module's state (limits, PIN hash, usage).
// The module owns it; the service only stores what the page hands over, gives
// it back on the next launch, and checks the parent PIN so the launcher cannot
// be used to switch the module off.

var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var modulesLib = require('./modules');

var MAX_BYTES = 64 * 1024;
var PIN_TRIES = 5;
var PIN_LOCK_MS = 60000;
var PIN_ROUNDS = 1000;

function sha256(text) {
    return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

// PIN hash scheme 1, the same as modules/shared/base.js.
function hashPin(pin, salt) {
    var h = sha256(salt + ':' + pin);
    for (var i = 0; i < PIN_ROUNDS; i++) h = sha256(h + salt);
    return h;
}

function sameText(a, b) {
    var x = Buffer.from ? Buffer.from(String(a)) : new Buffer(String(a));
    var y = Buffer.from ? Buffer.from(String(b)) : new Buffer(String(b));
    if (x.length !== y.length) return false;
    return crypto.timingSafeEqual ? crypto.timingSafeEqual(x, y) : String(a) === String(b);
}

// opts: { id: the module's (default 'screentime'), now }
function createModState(dataDir, opts) {
    opts = opts || {};
    var now = opts.now || Date.now;
    var id = opts.id || 'screentime';
    var file = dataDir ? path.join(dataDir, id + '-state.json') : null;
    // Our own count of wrong PINs, in its own file: the state file is the
    // page's and is replaced whenever the page saves. Kept on disk so that
    // restarting the service is not a way to get five more tries.
    var lockFile = dataDir ? path.join(dataDir, id + '-pinlock.json') : null;
    var memory;             // undefined until read
    var fails = 0;
    var lockedUntil = 0;

    function saveLock() {
        if (!lockFile) return;
        try { fs.writeFileSync(lockFile, JSON.stringify({ fails: fails, lockedUntil: lockedUntil })); } catch (e) { /* counted in memory */ }
    }

    if (lockFile && fs.existsSync(lockFile)) {
        try {
            var saved = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
            if (saved && saved.fails > 0 && saved.fails < PIN_TRIES) fails = Math.floor(saved.fails);
            if (saved && saved.lockedUntil > 0) lockedUntil = saved.lockedUntil;
        } catch (e) { /* unreadable: start counting again */ }
        // Never longer than one lock period, whatever the clock did meanwhile;
        // written back so the wait does not start over with every restart.
        if (lockedUntil > 0 && lockedUntil > now() + PIN_LOCK_MS) {
            lockedUntil = now() + PIN_LOCK_MS;
            saveLock();
        }
    }

    function get() {
        if (memory !== undefined) return memory;
        memory = null;
        if (file && fs.existsSync(file)) {
            try {
                var parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
                if (parsed && typeof parsed === 'object') memory = parsed;
            } catch (e) { /* unreadable: start without a seed */ }
        }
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
        if (file) {
            try {
                // Write beside it, then rename: a power cut never leaves half a file.
                fs.writeFileSync(file + '.tmp', json);
                fs.renameSync(file + '.tmp', file);
            } catch (e2) { /* kept in memory for this run */ }
        }
        return true;
    }

    function pinRecord() {
        var s = get();
        var p = s && s.pin;
        return p && p.scheme === 1 && typeof p.salt === 'string' && typeof p.hash === 'string' ? p : null;
    }

    // { ok: true } or { ok: false, status, error }
    function verifyPin(pin) {
        var record = pinRecord();
        if (!record) return { ok: true };
        var t = now();
        if (t < lockedUntil) {
            return { ok: false, status: 429, error: 'Too many wrong PINs. Try again in ' + Math.ceil((lockedUntil - t) / 1000) + ' s.' };
        }
        if (/^\d{4}$/.test(String(pin)) && sameText(hashPin(String(pin), record.salt), record.hash)) {
            if (fails || lockedUntil) { fails = 0; lockedUntil = 0; saveLock(); }
            return { ok: true };
        }
        fails++;
        if (fails >= PIN_TRIES) {
            fails = 0;
            lockedUntil = t + PIN_LOCK_MS;
            saveLock();
            return { ok: false, status: 429, error: 'Too many wrong PINs. Try again in ' + (PIN_LOCK_MS / 1000) + ' s.' };
        }
        saveLock();
        return { ok: false, status: 403, error: 'Wrong PIN. ' + (PIN_TRIES - fails) + ' tries left.' };
    }

    return {
        get: get,
        save: save,
        hasPin: function () { return !!pinRecord(); },
        verifyPin: verifyPin
    };
}

// { <id>: the state of that built-in module }
function createModStates(dataDir) {
    var all = {};
    modulesLib.BUILT_IN.forEach(function (mod) { all[mod.id] = createModState(dataDir, { id: mod.id }); });
    return all;
}

module.exports = { createModState: createModState, createModStates: createModStates, hashPin: hashPin };
