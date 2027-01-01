'use strict';

// The one parent PIN (modules/shared/base.js), as the modules in YouTube and the
// service use it: each has its copy, and they are brought together.

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { base } = require('../modules/shared/base.js');

const T0 = new Date(2026, 11, 15, 10, 0, 0).getTime();
const DAY = 86400000;
const SALT = 'abcdef0123456789';

// One copy: { s: what is saved, pins, changed: how often it asked to be saved }
function copy(saved) {
    const c = { s: base.readPin({}, JSON.parse(JSON.stringify(saved || {}))), changed: 0 };
    c.pins = base.pins(c.s, () => { c.changed++; });
    return c;
}

function withPin(pin = '1234') {
    const c = copy();
    c.pins.set(pin, T0, SALT);
    return c;
}

test('sha256 and the PIN hash match Node crypto', () => {
    const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
    for (const s of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'x'.repeat(300)]) {
        assert.strictEqual(base.sha256(s), sha(s), `length ${s.length}`);
    }
    let hash = sha(SALT + ':1234');
    for (let i = 0; i < 1000; i++) hash = sha(hash + SALT);
    assert.strictEqual(base.hashPin('1234', SALT), hash);
    assert.notStrictEqual(base.hashPin('1234', SALT), base.hashPin('1235', SALT));
});

test('five wrong tries lock it for a minute', () => {
    const { pins } = withPin();
    assert.deepStrictEqual(pins.check('1234', T0), { ok: true });
    for (let left = 4; left >= 1; left--) assert.deepStrictEqual(pins.check('0000', T0), { ok: false, triesLeft: left });
    assert.deepStrictEqual(pins.check('0000', T0), { ok: false, lockedSec: 60 });
    assert.deepStrictEqual(pins.check('1234', T0 + 30000), { ok: false, lockedSec: 30 }, 'the right PIN waits too');
    assert.deepStrictEqual(pins.check('1234', T0 + 60000), { ok: true });
    // A right PIN in between resets the count.
    pins.check('0000', T0 + 61000);
    pins.check('1234', T0 + 62000);
    assert.deepStrictEqual(pins.check('0000', T0 + 63000), { ok: false, triesLeft: 4 });
});

test('wrong tries and the lockout are saved, so a restart gives no new tries', () => {
    let c = withPin();
    for (let left = 4; left >= 2; left--) c.pins.check('0000', T0);
    c = copy(c.s);
    assert.deepStrictEqual(c.pins.check('0000', T0), { ok: false, triesLeft: 1 });
    assert.strictEqual(c.changed, 1, 'a wrong try asks to be saved');
    assert.deepStrictEqual(c.pins.check('0000', T0), { ok: false, lockedSec: 60 });
    c = copy(c.s);
    assert.deepStrictEqual(c.pins.check('1234', T0 + 30000), { ok: false, lockedSec: 30 });
    // Setting the clock back does not stretch the wait beyond a minute...
    assert.deepStrictEqual(c.pins.check('1234', T0 - DAY), { ok: false, lockedSec: 60 });
    // ...and the right PIN afterwards clears the count.
    assert.deepStrictEqual(c.pins.check('1234', T0 - DAY + 60000), { ok: true });
    assert.deepStrictEqual([c.s.pinFails, c.s.pinLockedUntil], [0, 0]);
    // A new PIN starts clean too.
    c.pins.check('0000', T0);
    c.pins.set('9999', T0, SALT);
    assert.strictEqual(c.s.pinFails, 0);
});

test('two copies: the PIN set last counts in both, and the wrong tries add up', () => {
    const a = withPin();
    const b = copy();
    const both = () => [a, b].map((c) => c.pins.sync([a.s, b.s]));
    a.changed = 0;
    assert.strictEqual(a.pins.sync([a.s, null, 'x', { pin: { scheme: 1, salt: 'x', hash: 'y' }, pinAt: T0 * 2 }]), false);
    assert.strictEqual(a.changed, 0, 'not a PIN: nothing changes');
    assert.deepStrictEqual(both(), [false, true], 'b says that it has another PIN now');

    // Three tries in one and two in the other are five.
    for (let i = 0; i < 3; i++) a.pins.check('0000', T0);
    assert.deepStrictEqual(both(), [false, false], 'only the tries changed');
    assert.deepStrictEqual(b.pins.check('0000', T0), { ok: false, triesLeft: 1 });
    assert.deepStrictEqual(b.pins.check('0000', T0), { ok: false, lockedSec: 60 });
    both();
    assert.deepStrictEqual(a.pins.check('1234', T0), { ok: false, lockedSec: 60 });
    assert.deepStrictEqual(a.pins.check('1234', T0 + 60000), { ok: true });
    both();
    assert.deepStrictEqual(b.pins.check('0000', T0 + 60000), { ok: false, triesLeft: 4 }, 'the right one cleared the count for both');

    // Changed in one, with the clock set back a day: still the later one.
    b.pins.set('9876', T0 - DAY, '0123456789abcdef');
    both();
    assert.deepStrictEqual(a.pins.check('9876', T0), { ok: true });
    assert.deepStrictEqual(a.pins.check('1234', T0), { ok: false, triesLeft: 4 });
});

test('a PIN without a date (Screen Time up to 0.3.1) never replaces one with a date', () => {
    const undated = { pin: withPin().s.pin };
    const c = copy();
    c.pins.sync([undated, c.s]);
    assert.strictEqual(c.pins.check('1234', T0).ok, true, 'without one of our own it is taken');
    c.pins.set('9876', T0, '0123456789abcdef');
    c.pins.sync([undated, c.s]);
    assert.strictEqual(c.pins.check('9876', T0).ok, true);
});
