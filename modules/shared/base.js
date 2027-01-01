/* What the rules of every built-in module share: reading back a saved state,
 * and the parent PIN. No DOM; plain ES5, like the cores that use it. The YT Mod
 * service uses it as well (service/lib/modstate.js), for the PIN in the launcher.
 */
(function (ST) {
    'use strict';

    var PIN_TRIES = 5;
    var PIN_LOCK_MS = 60000;
    var PIN_ROUNDS = 1000;

    // ---- SHA-256 (ASCII input, hex output) ------------------------------------

    var K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];

    function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

    function sha256(text) {
        var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
        var len = text.length;
        var total = (((len + 8) >> 6) + 1) * 16;
        var words = [];
        var i, j;
        for (i = 0; i < total; i++) words[i] = 0;
        for (i = 0; i < len; i++) words[i >> 2] |= (text.charCodeAt(i) & 0xff) << (24 - (i % 4) * 8);
        words[len >> 2] |= 0x80 << (24 - (len % 4) * 8);
        words[total - 1] = len * 8;

        var w = [];
        for (j = 0; j < total; j += 16) {
            var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
            for (i = 0; i < 64; i++) {
                if (i < 16) {
                    w[i] = words[j + i];
                } else {
                    var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
                    var s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
                    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
                }
                var t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
                var t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
                h = g; g = f; f = e; e = (d + t1) | 0;
                d = c; c = b; b = a; a = (t1 + t2) | 0;
            }
            H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
            H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
        }
        var hex = '';
        for (i = 0; i < 8; i++) hex += ('00000000' + (H[i] >>> 0).toString(16)).slice(-8);
        return hex;
    }

    // PIN hash, scheme 1. PINs are saved this way on TVs, so this must not change
    // without a new scheme number.
    function hashPin(pin, salt) {
        var h = sha256(salt + ':' + pin);
        for (var i = 0; i < PIN_ROUNDS; i++) h = sha256(h + salt);
        return h;
    }

    function randomSalt() {
        var s = '';
        for (var i = 0; i < 16; i++) s += Math.floor(Math.random() * 16).toString(16);
        return s;
    }

    // ---- saved state ------------------------------------------------------------

    function oneOf(list, value, fallback) {
        return list.indexOf(value) === -1 ? fallback : value;
    }

    function num(value) {
        return typeof value === 'number' && isFinite(value) && value > 0 ? value : 0;
    }

    // The state is kept in two places (localStorage and the YT Mod service);
    // whichever was saved last wins.
    function newer(a, b) {
        if (!a || typeof a !== 'object') return b;
        if (!b || typeof b !== 'object') return a;
        return num(b.savedAt) > num(a.savedAt) ? b : a;
    }

    // ---- the parent PIN -----------------------------------------------------------

    // YT Mod has one parent PIN, set in the launcher or in the list behind the
    // YELLOW button. The rules of the modules know nothing of it; shell.js keeps a
    // copy with each module's saved state, with the count of wrong tries:
    //
    //   pin             { scheme: 1, salt, hash } or null
    //   pinAt           when it was set; 0 when unknown (Screen Time up to 0.3.1)
    //   pinFails        wrong tries in a row
    //   pinLockedUntil  no tries before this
    //   pinTriedAt      when the two above last changed
    //
    // That way every version of a module and of the app finds it where it looks.
    // The copies are brought together by latestPin(): the PIN set last is right,
    // and so are the tries counted last. So switching a module off and on again
    // brings no old PIN back, and a second module gives no second set of tries.

    // A PIN as it is saved, or null if it is not one.
    function pinRecord(p) {
        if (!p || p.scheme !== 1 || !/^[0-9a-f]{8,64}$/.test(p.salt) || !/^[0-9a-f]{64}$/.test(p.hash)) return null;
        return { scheme: 1, salt: p.salt, hash: p.hash };
    }

    // The PIN part of a saved state `x`, checked, into the state `s`.
    function readPin(s, x) {
        s.pin = pinRecord(x.pin);
        s.pinAt = s.pin ? num(x.pinAt) : 0;
        s.pinFails = Math.min(PIN_TRIES, Math.floor(num(x.pinFails)));
        s.pinLockedUntil = num(x.pinLockedUntil);
        s.pinTriedAt = num(x.pinTriedAt);
        return s;
    }

    // states: saved states, any of them may be missing. The latest PIN and the
    // latest count of tries among them; of equally old ones, the first.
    function latestPin(states) {
        var out = readPin({}, {});
        var tried = false;
        for (var i = 0; i < states.length; i++) {
            if (!states[i] || typeof states[i] !== 'object') continue;
            var x = readPin({}, states[i]);
            if (x.pin && (!out.pin || x.pinAt > out.pinAt)) {
                out.pin = x.pin;
                out.pinAt = x.pinAt;
            }
            if (!tried || x.pinTriedAt > out.pinTriedAt) {
                tried = true;
                out.pinFails = x.pinFails;
                out.pinLockedUntil = x.pinLockedUntil;
                out.pinTriedAt = x.pinTriedAt;
            }
        }
        return out;
    }

    function pinText(s) {
        return JSON.stringify([s.pin && s.pin.salt, s.pin && s.pin.hash, s.pinAt, s.pinFails, s.pinLockedUntil, s.pinTriedAt]);
    }

    // The PIN kept in `s`; touch() is called whenever anything about it changed.
    function pins(s, touch) {
        // Always later than what it replaces, also after the clock was set back.
        function counted(fails, lockedUntil, now) {
            s.pinFails = fails;
            s.pinLockedUntil = lockedUntil;
            s.pinTriedAt = Math.max(now, s.pinTriedAt + 1);
            touch();
        }

        function set(pin, now, salt) {
            salt = salt || randomSalt();
            s.pin = { scheme: 1, salt: salt, hash: hashPin(String(pin), salt) };
            s.pinAt = Math.max(now, s.pinAt + 1);
            counted(0, 0, now);
        }

        // states: as in latestPin(), with our own among them. Returns whether
        // it is another PIN now.
        function sync(states) {
            var latest = latestPin(states);
            if (pinText(latest) === pinText(s)) return false;
            var before = s.pin && s.pin.hash;
            readPin(s, latest);
            touch();
            return (s.pin && s.pin.hash) !== before;
        }

        // { ok: true } | { ok: false, triesLeft } | { ok: false, lockedSec }
        function check(pin, now) {
            // Never longer than one lock period, whatever the clock did meanwhile.
            if (s.pinLockedUntil > now + PIN_LOCK_MS) counted(s.pinFails, now + PIN_LOCK_MS, now);
            if (now < s.pinLockedUntil) return { ok: false, lockedSec: Math.ceil((s.pinLockedUntil - now) / 1000) };
            if (s.pin && hashPin(String(pin), s.pin.salt) === s.pin.hash) {
                if (s.pinFails || s.pinLockedUntil) counted(0, 0, now);
                return { ok: true };
            }
            if (s.pinFails + 1 >= PIN_TRIES) {
                counted(0, now + PIN_LOCK_MS, now);
                return { ok: false, lockedSec: PIN_LOCK_MS / 1000 };
            }
            counted(s.pinFails + 1, 0, now);
            return { ok: false, triesLeft: PIN_TRIES - s.pinFails };
        }

        return { set: set, sync: sync, check: check, has: function () { return !!s.pin; } };
    }

    ST.base = {
        sha256: sha256,
        hashPin: hashPin,
        oneOf: oneOf,
        num: num,
        newer: newer,
        readPin: readPin,
        latestPin: latestPin,
        pins: pins
    };
})(typeof __ST !== 'undefined' ? __ST : module.exports);
