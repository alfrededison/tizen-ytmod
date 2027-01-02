'use strict';

// Math Tube's rules (modules/math-tube/src/core.js), driven with a fake clock:
// one tick a second, like the page does.

const test = require('node:test');
const assert = require('node:assert');
const { core } = require('../modules/math-tube/src/core.js');

const T0 = new Date(2026, 11, 15, 10, 0, 0).getTime();
const WATCHING = { visible: true, held: false };

// The same "random" numbers on every run.
function seeded(seed) {
    return () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
    };
}

function make(config, state) {
    const m = core.create({ state, random: seeded(7) });
    if (config) m.setConfig(config, T0);
    return m;
}

const restart = (m) => core.create({ state: JSON.parse(JSON.stringify(m.state())), random: seeded(8) });

function run(m, start, seconds, env = WATCHING) {
    let view;
    for (let i = 0; i <= seconds; i++) view = m.tick(start + i * 1000, env);
    return { view, end: start + seconds * 1000 };
}

const right = (m) => m.question().choices.indexOf(m.question().answer);
const wrong = (m) => (right(m) + 1) % 4;

test('every level: the sum is right, stays in its range, and has four different choices with one right', () => {
    const max = { 1: 10, 2: 20, 3: 100, 4: 100, 5: 1000 };
    const does = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b };
    for (const level of core.LEVEL) {
        const random = seeded(level);
        const ops = new Set();
        const places = new Set();
        for (let i = 0; i < 3000; i++) {
            const q = core.makeQuestion(level, random);
            const text = `level ${level}: ${JSON.stringify(q)}`;
            ops.add(q.op);
            places.add(q.choices.indexOf(q.answer));
            assert.strictEqual(does[q.op](q.a, q.b), q.answer, text);
            assert.strictEqual(q.choices.length, 4, text);
            assert.strictEqual(new Set(q.choices).size, 4, text);
            for (const n of [q.a, q.b, ...q.choices]) assert.ok(Number.isInteger(n) && n >= 0, text);
            assert.ok(q.choices.includes(q.answer), text);
            if (q.op === '+' || q.op === '-') assert.ok(q.a <= max[level] && q.answer <= max[level], text);
            else assert.ok(Math.min(q.a, q.b) >= 2, text);
        }
        assert.deepStrictEqual([...ops].sort(), level < 4 ? ['+', '-'] : ['*', '+', '-', '/']);
        assert.strictEqual(places.size, 4, 'the right answer can be anywhere');
    }
    // The ends of what a random source may give.
    for (const edge of [0, 1 - 1e-9]) for (const level of core.LEVEL) assert.strictEqual(new Set(core.makeQuestion(level, () => edge).choices).size, 4);
});

test('nothing is asked without a PIN, or with the interval off', () => {
    const noPin = core.create({});
    noPin.setConfig({ every: 5 }, T0);
    assert.deepStrictEqual(run(noPin, T0, 600, { on: false, visible: true }).view, { mode: 'off', dueInSec: null });
    const off = make();
    assert.strictEqual(off.config().every, 0, 'off until a parent chooses');
    assert.deepStrictEqual(run(off, T0, 600).view, { mode: 'ok', dueInSec: null });
    assert.strictEqual(off.leftSec(), null);
});

test('a question comes after the set time and stays until it is answered right; then the time starts again', () => {
    const m = make({ every: 5 });
    let r = run(m, T0, 299);
    assert.deepStrictEqual(r.view, { mode: 'ok', dueInSec: 1 });
    r = run(m, r.end, 1);
    assert.strictEqual(r.view.mode, 'quiz');
    assert.strictEqual(run(m, r.end, 600).view.mode, 'quiz');

    for (let i = 0; i < 20; i++) {
        const before = JSON.stringify(m.question());
        assert.strictEqual(m.answer(wrong(m), r.end), false);
        assert.strictEqual(JSON.stringify(m.question()), before, 'it stays, to be shown with the right answer');
        m.nextQuestion();
        assert.notStrictEqual(JSON.stringify(m.question()), before, 'then it is another one');
        assert.strictEqual(m.tick(r.end, WATCHING).mode, 'quiz');
    }
    assert.strictEqual(m.answer(right(m), r.end), true);
    assert.deepStrictEqual(m.tick(r.end, WATCHING), { mode: 'ok', dueInSec: 300 });
});

test('wrong answers in a row wait longer and longer, over a restart too, until a right one', () => {
    let m = make({ every: 5 });
    let at = run(m, T0, 300).end;
    assert.strictEqual(m.waitSec(), 0);
    const waits = [];
    for (let i = 0; i < 6; i++) {
        m.answer(wrong(m), at);
        assert.strictEqual(m.takeEvent(), true, 'saved at once');
        waits.push(m.waitSec());
        m = restart(m);
    }
    assert.deepStrictEqual(waits, [4, 8, 16, 30, 30, 30]);
    m.answer(right(m), at);
    at = run(m, at, 300).end;
    m.answer(wrong(m), at);
    assert.strictEqual(m.waitSec(), 4);
    m.skip(at);
    assert.strictEqual(m.waitSec(), 0);
});

test('a restart neither drops a waiting question nor gives the time back', () => {
    let m = make({ every: 5 });
    run(m, T0, 200);
    m = restart(m);
    assert.deepStrictEqual(run(m, T0 + 3600000, 50).view, { mode: 'ok', dueInSec: 50 });
    run(m, T0 + 3650000, 50);
    m = restart(m);
    assert.strictEqual(m.tick(T0 + 7200000, WATCHING).mode, 'quiz');
    m.skip(T0 + 7200000);
    assert.strictEqual(restart(m).tick(T0 + 7201000, WATCHING).mode, 'ok');
});

test('only viewing counts: not a hidden page, a sleeping TV, or while something else has the screen', () => {
    const m = make({ every: 5 });
    run(m, T0, 100);
    run(m, T0 + 100000, 600, { visible: false, held: false });
    let v = run(m, T0 + 700000, 600, { visible: true, held: true }).view;
    assert.deepStrictEqual(v, { mode: 'ok', dueInSec: null }, 'no countdown either');
    assert.strictEqual(m.leftSec(), 200, 'but it is known what is left');
    v = m.tick(T0 + 1301000, WATCHING);
    assert.strictEqual(v.dueInSec, 199);
    assert.strictEqual(m.tick(T0 + 9000000, WATCHING).dueInSec, 184, 'a long gap is 15 seconds at most');
});

test('several questions each time: the video waits for that many right answers, over a restart too', () => {
    let m = make({ every: 5, count: 3 });
    const at = run(m, T0, 300).end;
    assert.strictEqual(m.toGo(), 3);
    m.answer(wrong(m), at);
    assert.strictEqual(m.toGo(), 3, 'a wrong answer does not count');
    m.nextQuestion();
    const before = JSON.stringify(m.question());
    m.takeEvent();
    assert.strictEqual(m.answer(right(m), at), true);
    assert.strictEqual(m.takeEvent(), true, 'saved at once');
    assert.notStrictEqual(JSON.stringify(m.question()), before, 'the next one is there');
    assert.deepStrictEqual([m.tick(at, WATCHING).mode, m.toGo(), m.waitSec()], ['quiz', 2, 0]);
    m = restart(m);
    assert.deepStrictEqual([m.tick(at, WATCHING).mode, m.toGo()], ['quiz', 2]);
    m.answer(right(m), at);
    assert.strictEqual(m.tick(at, WATCHING).mode, 'quiz');
    m.answer(right(m), at);
    assert.deepStrictEqual(m.tick(at, WATCHING), { mode: 'ok', dueInSec: 300 });
    assert.strictEqual(m.toGo(), 3, 'all of them again the next time');

    // A skip is for all that are left.
    const end = run(m, at, 300).end;
    m.answer(right(m), end);
    m.skip(end);
    assert.deepStrictEqual([m.tick(end, WATCHING).mode, m.toGo()], ['ok', 3]);
});

test('no sum comes twice among the questions of one time', () => {
    for (const level of core.LEVEL) for (let n = 0; n < 200; n++) {
        const m = core.create({ state: { due: true, config: { every: 5, count: 10, level } }, random: seeded(n * 31 + level) });
        const sums = new Set();
        for (let i = 0; i < 10; i++) {
            const q = m.question();
            sums.add(`${q.a} ${q.op} ${q.b}`);
            m.answer(right(m), T0);
        }
        assert.strictEqual(sums.size, 10, `level ${level}`);
    }
});

test('settings: stepping through smaller counts does not end the questions that are up', () => {
    const m = make({ every: 5, count: 5 });
    const at = run(m, T0, 300).end;
    for (let i = 0; i < 3; i++) m.answer(right(m), at);
    m.setConfig({ count: 1 }, at);
    assert.deepStrictEqual([m.tick(at, WATCHING).mode, m.toGo()], ['quiz', 1]);
    m.setConfig({ count: 10 }, at);
    assert.strictEqual(m.toGo(), 7);
    m.setConfig({ count: 2 }, at);
    m.answer(right(m), at);
    assert.strictEqual(m.tick(at, WATCHING).mode, 'ok');
});

test('settings: another interval starts afresh, another level asks another question, off takes it away', () => {
    const m = make({ every: 30, level: 1 });
    let r = run(m, T0, 20 * 60);
    // On the way to 45 or 10 a parent passes intervals shorter than what was watched.
    m.setConfig({ every: 10 }, r.end);
    assert.deepStrictEqual(m.tick(r.end, WATCHING), { mode: 'ok', dueInSec: 600 });
    r = run(m, r.end, 600);
    assert.strictEqual(r.view.mode, 'quiz');
    m.setConfig({ level: 5 }, r.end);
    assert.strictEqual(m.tick(r.end, WATCHING).mode, 'quiz');
    assert.deepStrictEqual(m.config(), { every: 10, count: 1, level: 5 });
    m.setConfig({ every: 0 }, r.end);
    assert.deepStrictEqual(m.tick(r.end, WATCHING), { mode: 'ok', dueInSec: null });
    m.setConfig({ every: 7, count: 4, level: 99 }, r.end);
    assert.deepStrictEqual(m.config(), { every: 0, count: 1, level: 2 }, 'unknown values are refused');
});

test('state: bad data falls back to defaults', () => {
    const clean = core.sanitize(null);
    for (const bad of [undefined, 5, 'x', [], { config: { every: 3, count: 0, level: '2' }, due: true, solved: 2, sinceSec: -1 }]) assert.deepStrictEqual(core.sanitize(bad), clean);
    assert.strictEqual(core.sanitize({ due: true, config: { every: 5 } }).due, true);
});
