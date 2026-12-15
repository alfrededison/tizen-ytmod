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
    m.setConfig({ daily: 30, askSession: true }, T0);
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

test('session: a parent starts it, it locks when used up, the next launch asks again', () => {
    const m = make({ askSession: true, grace: 0 });
    assert.strictEqual(m.tick(T0, WATCHING).mode, 'prompt');
    run(m, T0, 300);
    assert.strictEqual(m.usedMinutes(), 0, 'waiting at the prompt is not viewing');

    m.startSession(15, T0);
    const a = run(m, T0, 14 * 60);
    assert.strictEqual(a.view.mode, 'ok');
    assert.strictEqual(Math.round(a.view.sessionRemainingSec), 60);
    const b = run(m, a.end, 61);
    assert.strictEqual(b.view.mode, 'locked');
    assert.strictEqual(b.view.reason, 'session');

    const next = make(null, { state: JSON.parse(JSON.stringify(m.state())), launchId: 'L2' });
    const v = next.tick(b.end + MIN, WATCHING);
    assert.strictEqual(v.mode, 'prompt');
    assert.strictEqual(v.resumable, false, 'a used-up session cannot be resumed');
});

test('an unfinished session can be resumed on the next launch; a reload just continues', () => {
    const m = make({ askSession: true });
    m.startSession(15, T0);
    const a = run(m, T0, 5 * 60);
    const saved = JSON.parse(JSON.stringify(m.state()));

    const reload = make(null, { state: saved, launchId: 'L1' });
    assert.strictEqual(reload.tick(a.end + 1000, WATCHING).mode, 'ok');

    const relaunch = make(null, { state: saved, launchId: 'L2' });
    const v = relaunch.tick(a.end + 1000, WATCHING);
    assert.strictEqual(v.mode, 'prompt');
    assert.strictEqual(v.resumable, true);
    assert.strictEqual(Math.round(v.sessionRemainingSec), 600);
    relaunch.resumeSession(a.end + 1000);
    const after = relaunch.tick(a.end + 2000, WATCHING);
    assert.strictEqual(after.mode, 'ok');
    assert.ok(after.remainingSec <= 600 && after.remainingSec > 590);
});

test('"no limit this time" lifts every limit for this launch and counts nothing', () => {
    const m = make({ askSession: true, daily: 30, breakEvery: 20 });
    m.startSession(0, T0);
    const { view } = run(m, T0, 3 * 3600);
    assert.strictEqual(view.mode, 'ok');
    assert.strictEqual(view.unlimited, true);
    assert.strictEqual(m.usedMinutes(), 0);
    // The next launch is limited again.
    const next = make(null, { state: JSON.parse(JSON.stringify(m.state())), launchId: 'L2' });
    assert.strictEqual(next.tick(T0 + 4 * 3600000, WATCHING).mode, 'prompt');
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
    let m = make({ askSession: true, daily: 120, grace: 0 });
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

test('extend from the daily lock at launch also starts the session it implies', () => {
    const used = make({ daily: 30, grace: 0 });
    const r = run(used, T0, 30 * 60 + 5);
    used.setConfig({ askSession: true }, r.end);
    const m = make(null, { state: JSON.parse(JSON.stringify(used.state())), launchId: 'L2' });
    assert.strictEqual(m.tick(r.end + 1000, WATCHING).mode, 'locked');
    m.extend(15, r.end + 1000);
    const v = m.tick(r.end + 2000, WATCHING);
    assert.strictEqual(v.mode, 'ok', 'no second PIN prompt for a session');
    assert.ok(Math.abs(v.remainingSec - 900) < 3);
});

test('eye break: warned a minute before, not counted, ends by itself or with skipBreak', () => {
    const m = make({ breakEvery: 20, breakLen: 5 });
    const a = run(m, T0, 19 * 60 + 30);
    assert.deepStrictEqual(a.warns, ['break']);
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
    const restart = (m) => core.create({ state: JSON.parse(JSON.stringify(m.state())), launchId: 'L2' });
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
        assert.deepStrictEqual(s.config, { daily: 0, askSession: false, grace: 5, breakEvery: 0, breakLen: 5 });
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

    const m = make({ daily: 60, askSession: true, breakEvery: 30 });
    m.startSession(30, T0);
    run(m, T0, 600);
    const copy = core.sanitize(JSON.parse(JSON.stringify(m.state())));
    assert.deepStrictEqual(copy, m.state());
    assert.ok(m.takeEvent());
    assert.strictEqual(m.takeEvent(), false);
});
