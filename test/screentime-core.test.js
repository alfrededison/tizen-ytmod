'use strict';

// The Screen Time rules (modules/screentime/src/core.js), driven with a fake
// clock: one tick a second, like the page does.

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { core } = require('../modules/screentime/src/core.js');
const modstate = require('../service/lib/modstate');

const MIN = 60000;
// 10:00 local time, far from midnight.
const T0 = new Date(2026, 11, 15, 10, 0, 0).getTime();
const SALT = 'abcdef0123456789';
const WATCHING = { visible: true, video: null };

const restart = (m, launchId = 'L2') => core.create({ state: JSON.parse(JSON.stringify(m.state())), launchId });

function make(config, { state, launchId = 'L1' } = {}) {
    const m = core.create({ state, launchId });
    if (!m.hasPin()) m.setPin('1234', T0, SALT);
    if (config) m.setConfig(config, T0);
    return m;
}

// Ticks once a second from `start` for `seconds`; returns the last view, every
// warning on the way and the time it ended at.
function run(m, start, seconds, env = WATCHING) {
    let view;
    const warns = [];
    for (let i = 0; i <= seconds; i++) {
        view = m.tick(start + i * 1000, typeof env === 'function' ? env(i) : env);
        if (view.warn) warns.push(view.warn);
    }
    return { view, warns, end: start + seconds * 1000 };
}

const playing = (id, leftSec) => ({ visible: true, video: { id, playing: true, ended: false, leftSec } });

test('sha256 and the PIN hash match Node crypto and the service', () => {
    for (const s of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'x'.repeat(300)]) {
        assert.strictEqual(core.sha256(s), crypto.createHash('sha256').update(s).digest('hex'), `length ${s.length}`);
    }
    assert.strictEqual(core.hashPin('1234', SALT), modstate.hashPin('1234', SALT));
    assert.notStrictEqual(core.hashPin('1234', SALT), core.hashPin('1235', SALT));
});

test('without a PIN nothing is limited or counted', () => {
    const m = core.create({ launchId: 'L1' });
    m.setConfig({ daily: 30 }, T0);
    const { view } = run(m, T0, 3600);
    assert.strictEqual(view.mode, 'off');
    assert.strictEqual(m.usedMinutes(), 0);
});

test('daily limit: warns at 5 and 1 minutes, then locks', () => {
    const m = make({ daily: 30, grace: 0 });
    const a = run(m, T0, 29 * 60);
    assert.strictEqual(a.view.mode, 'ok');
    assert.strictEqual(Math.round(a.view.remainingSec), 60);
    assert.deepStrictEqual(a.warns, ['5', '1']);
    const b = run(m, a.end, 61);
    assert.strictEqual(b.view.mode, 'locked');
    assert.strictEqual(b.view.reason, 'daily');
    // Locked time is not counted.
    run(m, b.end, 600);
    assert.strictEqual(m.usedMinutes(), 30);
});

test('a long gap between ticks counts 15 seconds at most; a hidden page counts nothing', () => {
    const m = make({ daily: 60 });
    m.tick(T0, WATCHING);
    m.tick(T0 + 10 * MIN, WATCHING);
    assert.strictEqual(m.state().usedSec, 15);
    run(m, T0 + 10 * MIN, 120, { visible: false, video: null });
    assert.strictEqual(m.state().usedSec, 15);
});

test('usage starts again on a new day, and added time does not carry over', () => {
    const late = new Date(2026, 11, 15, 23, 50, 0).getTime();
    const m = make({ daily: 30, grace: 0 });
    m.addToday(15, late);
    run(m, late, 9 * 60);
    assert.strictEqual(m.usedMinutes(), 9);
    assert.strictEqual(m.dailyLimitMinutes(), 45);
    const { view } = run(m, late + 11 * MIN, 5);
    assert.strictEqual(m.usedMinutes(), 0);
    assert.strictEqual(m.dailyLimitMinutes(), 30);
    assert.strictEqual(view.mode, 'ok');
});

test('session: while it runs the daily limit and eye breaks do not apply, and it uses none of today', () => {
    const m = make({ daily: 30, breakEvery: 20, breakLen: 5, grace: 0 });
    // Nothing asks for a session; it is started in the middle of viewing.
    let r = run(m, T0, 19 * 60);
    assert.deepStrictEqual([r.view.mode, r.view.remainingSec], ['ok', 11 * 60]);
    m.startSession(60, r.end);
    r = run(m, r.end, 59 * 60);
    assert.deepStrictEqual([r.view.mode, r.view.remainingSec, r.view.sessionRemainingSec], ['ok', 60, 60]);
    assert.deepStrictEqual(r.warns, ['5', '1'], 'its own warnings, none for a break');
    assert.strictEqual(r.view.breakInSec, null);
    assert.strictEqual(m.usedMinutes(), 19);
    r = run(m, r.end, 61);
    assert.deepStrictEqual([r.view.mode, r.view.reason], ['locked', 'session']);

    // Ended by a parent: back to what was left of today and of the 20 minutes.
    m.endSession(r.end);
    r = run(m, r.end, 5);
    assert.strictEqual(r.view.mode, 'ok');
    assert.ok(Math.abs(r.view.remainingSec - 11 * 60) <= 6, String(r.view.remainingSec));
});

test('session: starts from the daily lock and from an eye break; ending it brings the daily lock back', () => {
    let m = make({ daily: 30, grace: 0 });
    let r = run(m, T0, 30 * 60 + 5);
    assert.strictEqual(r.view.reason, 'daily');
    m.startSession(15, r.end);
    r = run(m, r.end, 10 * 60);
    assert.strictEqual(r.view.mode, 'ok');
    m.endSession(r.end);
    assert.deepStrictEqual([m.tick(r.end + 1000, WATCHING).reason, m.usedMinutes()], ['daily', 30]);

    m = make({ breakEvery: 20, breakLen: 5 });
    r = run(m, T0, 20 * 60);
    assert.strictEqual(r.view.mode, 'break');
    m.startSession(15, r.end);
    r = run(m, r.end, 60);
    assert.strictEqual(r.view.mode, 'ok');
    m.endSession(r.end);
    assert.strictEqual(m.tick(r.end + 1000, WATCHING).mode, 'ok', 'the interrupted break does not come back');
});

test('session: the current video may finish when it is over', () => {
    const m = make({ daily: 30, grace: 5 });
    m.startSession(15, T0);
    let r = run(m, T0, 15 * 60 + 10, playing('a', 400));
    assert.strictEqual(r.view.mode, 'grace');
    assert.strictEqual(m.usedMinutes(), 0);
    const v = m.tick(r.end + 1000, playing('b', 400));
    assert.deepStrictEqual([v.mode, v.reason], ['locked', 'session']);

    // Ended by a parent during the grace: simply back to the daily limit.
    m.startSession(15, r.end + 2000);
    r = run(m, r.end + 2000, 15 * 60 + 10, playing('b', 400));
    assert.strictEqual(r.view.mode, 'grace');
    m.endSession(r.end);
    assert.strictEqual(m.tick(r.end + 1000, playing('b', 400)).mode, 'ok');
});

test('session: a restart neither ends it nor unlocks a used-up one', () => {
    let m = make({ daily: 120, grace: 0 });
    m.startSession(15, T0);
    let r = run(m, T0, 5 * 60);
    m = restart(m);
    r = run(m, r.end + 10 * MIN, 1);
    assert.strictEqual(r.view.mode, 'ok');
    assert.strictEqual(r.view.sessionRemainingSec, 599);
    r = run(m, r.end, 600);
    assert.strictEqual(r.view.reason, 'session');
    m = restart(m, 'L3');
    assert.deepStrictEqual([m.tick(r.end + MIN, WATCHING).mode, m.hasSession()], ['locked', true]);
});

test('session: a new day clears it, unless it is being watched across midnight', () => {
    const midnight = new Date(2026, 11, 16, 0, 0, 0).getTime();
    // Used up, or left unfinished, the evening before.
    for (const seconds of [15 * 60 + 5, 5 * 60]) {
        const m = make({ daily: 30, grace: 0 });
        m.startSession(15, T0);
        run(m, T0, seconds);
        const v = restart(m).tick(midnight + 8 * 60 * MIN, WATCHING);
        assert.deepStrictEqual([v.mode, v.remainingSec, v.sessionRemainingSec], ['ok', 1800, null]);
    }
    const m = make({ daily: 30, grace: 0 });
    m.startSession(15, midnight - 5 * MIN);
    const { view } = run(m, midnight - 5 * MIN, 10 * 60);
    assert.strictEqual(view.sessionRemainingSec, 300);
});

test('"no limit this time" lifts every limit until the app is closed and counts nothing', () => {
    const m = make({ daily: 30, breakEvery: 20 });
    m.startSession(0, T0);
    const { view, end } = run(m, T0, 3 * 3600);
    assert.strictEqual(view.mode, 'ok');
    assert.strictEqual(view.unlimited, true);
    assert.strictEqual(m.usedMinutes(), 0);
    assert.strictEqual(restart(m, 'L1').tick(end + 1000, WATCHING).unlimited, true, 'a reload keeps it');
    const v = restart(m).tick(end + MIN, WATCHING);
    assert.deepStrictEqual([v.unlimited, v.remainingSec], [false, 1800]);
});

test('grace: the current video may finish, but only that one and only for the grace time', () => {
    const start = (grace) => {
        const m = make({ daily: 30, grace });
        return { m, at: run(m, T0, 30 * 60 - 2, playing('a', 500)).end };
    };

    // The video ends two minutes later.
    let { m, at } = start(5);
    let r = run(m, at, 60, (i) => playing('a', 120 - i));
    assert.strictEqual(r.view.mode, 'grace');
    assert.ok(r.view.graceSec <= 62 && r.view.graceSec >= 58, String(r.view.graceSec));
    r = run(m, r.end, 70, (i) => playing('a', 60 - i));
    assert.strictEqual(r.view.mode, 'locked');
    assert.ok(m.usedMinutes() >= 31, 'the grace time is viewing time');

    // The next video starts: no grace for it.
    ({ m, at } = start(5));
    r = run(m, at, 10, playing('a', 400));
    assert.strictEqual(r.view.mode, 'grace');
    assert.strictEqual(m.tick(r.end + 1000, playing('b', 400)).mode, 'locked');
    assert.strictEqual(m.tick(r.end + 2000, playing('b', 400)).mode, 'locked', 'and no second grace');

    // A long video: locked when the grace time is over.
    ({ m, at } = start(3));
    r = run(m, at, 2 * 60, playing('a', 5000));
    assert.strictEqual(r.view.mode, 'grace');
    assert.strictEqual(run(m, r.end, 70, playing('a', 5000)).view.mode, 'locked');

    // Nothing playing when the time runs out, or grace switched off: locked at once.
    ({ m, at } = start(5));
    assert.strictEqual(run(m, at, 5, WATCHING).view.mode, 'locked');
    ({ m, at } = start(0));
    assert.strictEqual(run(m, at, 5, playing('a', 400)).view.mode, 'locked');
});

test('extend gives the minutes now: the session gets them, today only what it is short of', () => {
    // Session over, plenty left today.
    let m = make({ daily: 120, grace: 0 });
    m.startSession(15, T0);
    let r = run(m, T0, 15 * 60 + 5);
    assert.strictEqual(r.view.mode, 'locked');
    m.extend(5, r.end);
    let v = m.tick(r.end + 1000, WATCHING);
    assert.strictEqual(v.mode, 'ok');
    assert.ok(Math.abs(v.remainingSec - 300) < 3, String(v.remainingSec));
    assert.strictEqual(m.state().extraSec, 0);

    // Today used up: today's limit grows by exactly the extension.
    m = make({ daily: 30, grace: 0 });
    r = run(m, T0, 30 * 60 + 5);
    assert.strictEqual(r.view.reason, 'daily');
    m.extend(15, r.end);
    v = m.tick(r.end + 1000, WATCHING);
    assert.strictEqual(v.mode, 'ok');
    assert.ok(Math.abs(v.dailyRemainingSec - 900) < 3, String(v.dailyRemainingSec));

    // After the extension it locks again, and a later grace is possible again.
    r = run(m, r.end, 15 * 60 + 5);
    assert.strictEqual(r.view.mode, 'locked');
});

test('pastDaily: a session longer than what is left of today; never for adding to today itself', () => {
    const m = make({ daily: 60, grace: 0 });
    const r = run(m, T0, 20 * 60);
    assert.deepStrictEqual([15, 30, 45, 60, 0].map((n) => m.pastDaily(n, false)), [null, null, 40, 40, 40]);
    assert.strictEqual(m.pastDaily(15, true), null, 'no session: the minutes go to today');
    m.startSession(30, r.end);
    assert.deepStrictEqual([5, 15].map((n) => m.pastDaily(n, true)), [null, 40], 'the session as a whole counts');
    m.endSession(r.end);
    run(m, r.end, 41 * 60);
    assert.deepStrictEqual([m.pastDaily(15, false), m.pastDaily(5, true)], [0, null]);
    m.setConfig({ daily: 0 }, r.end);
    assert.strictEqual(m.pastDaily(0, false), null, 'no daily limit, nothing to go past');
});

test('a state saved by 0.1.0, which asked at every start, brings no session along', () => {
    const old = { config: { daily: 30, askSession: true, grace: 5, breakEvery: 0, breakLen: 5 }, session: { launchId: 'L0', limitSec: 900, usedSec: 900, unlimited: false, startedAt: T0 } };
    const m = make(null, { state: old });
    const v = m.tick(T0, WATCHING);
    assert.deepStrictEqual([v.mode, v.remainingSec], ['ok', 1800]);
    // A session started from now on is kept.
    m.startSession(15, T0);
    assert.strictEqual(restart(m).hasSession(), true);
});

test('eye break: warned a minute before, not counted, ends by itself or with skipBreak', () => {
    const m = make({ breakEvery: 20, breakLen: 5 });
    const a = run(m, T0, 19 * 60 + 30);
    assert.deepStrictEqual(a.warns, ['break']);
    assert.strictEqual(a.view.breakInSec, 30, 'the seconds until the break, for the countdown');
    const b = run(m, a.end, 31);
    assert.strictEqual(b.view.mode, 'break');
    assert.ok(b.view.breakRemainingSec > 290 && b.view.breakRemainingSec <= 300);
    const used = m.state().usedSec;
    const c = run(m, b.end, 4 * 60);
    assert.strictEqual(c.view.mode, 'break');
    assert.strictEqual(m.state().usedSec, used);
    const d = run(m, c.end, 61);
    assert.strictEqual(d.view.mode, 'ok');

    // The next one is due after another full 20 minutes.
    const e = run(m, d.end, 19 * 60);
    assert.strictEqual(e.view.mode, 'ok');
    const f = run(m, e.end, 2 * 60);
    assert.strictEqual(f.view.mode, 'break');
    m.skipBreak(f.end);
    assert.strictEqual(m.tick(f.end + 1000, WATCHING).mode, 'ok');
});

test('time away as long as a break counts as the break', () => {
    const m = make({ breakEvery: 20, breakLen: 5 });
    const a = run(m, T0, 15 * 60);
    // TV off for six minutes, then ten more minutes of viewing: no break yet.
    const b = run(m, a.end + 6 * MIN, 10 * 60);
    assert.strictEqual(b.view.mode, 'ok');
    assert.ok(m.state().sinceBreakSec < 11 * 60);
});

test('PIN: five wrong tries lock the pad for a minute', () => {
    const m = make();
    assert.deepStrictEqual(m.checkPin('1234', T0), { ok: true });
    for (let left = 4; left >= 1; left--) assert.deepStrictEqual(m.checkPin('0000', T0), { ok: false, triesLeft: left });
    assert.deepStrictEqual(m.checkPin('0000', T0), { ok: false, lockedSec: 60 });
    assert.deepStrictEqual(m.checkPin('1234', T0 + 30000), { ok: false, lockedSec: 30 }, 'the right PIN waits too');
    assert.deepStrictEqual(m.checkPin('1234', T0 + 60000), { ok: true });
    // A right PIN in between resets the count.
    m.checkPin('0000', T0 + 61000);
    m.checkPin('1234', T0 + 62000);
    assert.deepStrictEqual(m.checkPin('0000', T0 + 63000), { ok: false, triesLeft: 4 });
});

test('PIN: wrong tries and the lockout are part of the saved state, so a restart gives no new tries', () => {
    let m = make();
    for (let left = 4; left >= 2; left--) m.checkPin('0000', T0);
    m = restart(m);
    assert.deepStrictEqual(m.checkPin('0000', T0), { ok: false, triesLeft: 1 });
    assert.ok(m.takeEvent(), 'a wrong try asks to be saved');
    assert.deepStrictEqual(m.checkPin('0000', T0), { ok: false, lockedSec: 60 });
    m = restart(m);
    assert.deepStrictEqual(m.checkPin('1234', T0 + 30000), { ok: false, lockedSec: 30 });
    // Setting the clock back does not stretch the wait beyond a minute...
    assert.deepStrictEqual(m.checkPin('1234', T0 - 24 * 60 * MIN), { ok: false, lockedSec: 60 });
    // ...and the right PIN afterwards clears the count.
    assert.deepStrictEqual(m.checkPin('1234', T0 - 24 * 60 * MIN + 60000), { ok: true });
    assert.deepStrictEqual([m.state().pinFails, m.state().pinLockedUntil], [0, 0]);
    // A new PIN starts clean too.
    m.checkPin('0000', T0);
    m.setPin('9999', T0, SALT);
    assert.strictEqual(m.state().pinFails, 0);
});

test('setting the clock back keeps today\'s usage; only a date reached going forward starts a new day', () => {
    const DAY = 24 * 60 * MIN;
    const m = make({ daily: 30, breakEvery: 20, breakLen: 5 });
    // 19 minutes watched: 11 left today, one minute before the eye break.
    let r = run(m, T0, 19 * 60);
    assert.deepStrictEqual([r.view.mode, r.view.remainingSec], ['ok', 11 * 60]);

    // The TV's clock is set to yesterday, then to last week.
    let v = m.tick(r.end - DAY, WATCHING);
    assert.strictEqual(v.remainingSec, 11 * 60, 'nothing is given back');
    assert.strictEqual(m.state().day, core.dayKey(r.end - DAY), 'the usage now belongs to that date');
    const again = core.create({ state: JSON.parse(JSON.stringify(m.state())), launchId: 'L1' });
    assert.strictEqual(again.tick(r.end - 7 * DAY, WATCHING).remainingSec, 11 * 60, 'also after a restart');

    // An eye break running when the clock goes back does not become a day long.
    r = run(m, r.end - DAY, 61);
    assert.strictEqual(r.view.mode, 'break');
    v = m.tick(r.end - 3 * DAY, WATCHING);
    assert.deepStrictEqual([v.mode, v.breakRemainingSec], ['break', 300]);
    assert.strictEqual(m.tick(r.end - 3 * DAY + 5 * MIN, WATCHING).mode, 'ok');

    // The date moving on (the night passing, or a clock set forward) is a new day.
    // (The 15 seconds are the most one gap between two ticks ever counts.)
    assert.strictEqual(m.tick(r.end - 2 * DAY, WATCHING).remainingSec, 30 * 60 - 15);
    assert.strictEqual(m.state().extraSec, 0);
});

test('state: bad data falls back to defaults, the newer copy wins, JSON round trip keeps everything', () => {
    for (const bad of [null, 'x', 42, [], { config: 'no', pin: { scheme: 2 }, usedSec: -5, session: 'x' }]) {
        const s = core.sanitize(bad);
        assert.deepStrictEqual(s.config, { daily: 0, grace: 5, breakEvery: 0, breakLen: 5 });
        assert.strictEqual(s.pin, null);
        assert.strictEqual(s.usedSec, 0);
        assert.strictEqual(s.session, null);
    }
    assert.strictEqual(core.sanitize({ config: { daily: 31, grace: 7, breakEvery: 20 } }).config.daily, 0);
    assert.strictEqual(core.sanitize({ config: { daily: 31, grace: 7, breakEvery: 20 } }).config.breakEvery, 20);

    assert.strictEqual(core.pickNewer({ savedAt: 5, usedSec: 1 }, { savedAt: 9, usedSec: 2 }).usedSec, 2);
    assert.strictEqual(core.pickNewer({ savedAt: 9, usedSec: 1 }, { savedAt: 5, usedSec: 2 }).usedSec, 1);
    assert.strictEqual(core.pickNewer(null, { savedAt: 5, usedSec: 2 }).usedSec, 2);
    assert.strictEqual(core.pickNewer(undefined, null).usedSec, 0);

    const m = make({ daily: 60, breakEvery: 30 });
    m.startSession(30, T0);
    run(m, T0, 600);
    const copy = core.sanitize(JSON.parse(JSON.stringify(m.state())));
    assert.deepStrictEqual(copy, m.state());
    assert.ok(m.takeEvent());
    assert.strictEqual(m.takeEvent(), false);
});
