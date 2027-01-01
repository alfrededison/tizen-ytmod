'use strict';

// The built Math Tube in a real page, alone and next to the built Screen Time:
// that it stops the video until the right answer, keeps keys from the page,
// and that the two never fight over the screen, the keys or the PIN.

const test = require('node:test');
const assert = require('node:assert');
const { CHROME, WATCH_PAGE, runWith, openPage, noon, savedPin, screenTimeState, KEY } = require('./lib/chromium');

const skip = !CHROME && 'no Chromium found';
const PIN = [1, 2, 3, 4].map(KEY.d);
const MODE = 'window.__ytmodMathTube && window.__ytmodMathTube.view().mode';
const ST_MODE = 'window.__ytmodScreenTime.view().mode';
const PAUSED = 'document.getElementById("v").paused';
// Reads from one module's own layer.
const read = (root, sel) => `(document.querySelector("#ytmod-${root} .ytmod-st-${sel}") || { textContent: null }).textContent`;
const math = (sel) => read('mathtube', sel);
const screenTime = (sel) => read('screentime', sel);
const FOCUS = '(document.querySelector("#ytmod-mathtube .ytmod-st-item.ytmod-st-focus span") || { textContent: null }).textContent';
const ST_FOCUS = FOCUS.replace('mathtube', 'screentime');

function mathState(config, extra) {
    return Object.assign({ v: 1, savedAt: noon(), pin: savedPin(), config: Object.assign({ every: 5, level: 2 }, config) }, extra);
}

// What the quiz shows: { sum, answer (worked out here), tiles }.
async function quiz(page) {
    const q = await page.evaluate('({ sum: ' + math('overlay .ytmod-st-big') + ', tiles: [].map.call(document.querySelectorAll("#ytmod-mathtube .ytmod-st-tile"), function (e) { return e.textContent; }), focus: [].findIndex.call(document.querySelectorAll("#ytmod-mathtube .ytmod-st-tile"), function (e) { return /focus/.test(e.className); }) })');
    const m = /^(\d+) ([+−×÷]) (\d+) = \?$/.exec(q.sum);
    assert.ok(m, q.sum);
    const [a, b] = [Number(m[1]), Number(m[3])];
    q.answer = String({ '+': a + b, '−': a - b, '×': a * b, '÷': a / b }[m[2]]);
    assert.ok(q.tiles.length === 4 && q.tiles.includes(q.answer), JSON.stringify(q));
    return q;
}

// Moves to the answer (or away from it) and presses OK.
async function reply(page, q, right) {
    const to = right ? q.tiles.indexOf(q.answer) : q.tiles.findIndex((x) => x !== q.answer);
    const steps = Math.abs(to - q.focus);
    await page.key(...Array(steps).fill(to > q.focus ? KEY.RIGHT : KEY.LEFT), KEY.ENTER);
}

test('Math Tube: counts down, stops the video, asks again after a wrong answer, and goes on after a right one', { skip }, async (t) => {
    // 40 seconds before the question: 4 s at 10x.
    const run = await runWith(t, '', { html: WATCH_PAGE, modules: { 'math-tube': mathState({}, { sinceSec: 260 }) }, clock: { scale: 10, base: noon() } });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(math('caption') + ' === "Math time coming up!"');
    assert.strictEqual(await page.evaluate(PAUSED), false);

    await page.until(MODE + ' === "quiz" && ' + PAUSED);
    assert.strictEqual(await page.evaluate(math('title')), 'Math time!');
    assert.strictEqual(await page.evaluate('document.querySelectorAll("#ytmod-mathtube .ytmod-st-hero svg rect").length'), 8, 'headed by the calculator');
    assert.strictEqual(await page.evaluate(math('timer')), null, 'the countdown card is gone');
    const first = await quiz(page);
    // BACK and the like are no way out.
    await page.key(KEY.ESC, KEY.A, KEY.UP);
    assert.strictEqual(await page.evaluate(math('title')), 'Math time!');

    await reply(page, first, false);
    assert.strictEqual(await page.evaluate(math('title')), 'Not quite!');
    assert.strictEqual(await page.evaluate(math('overlay .ytmod-st-big')), first.sum.replace('?', first.answer));
    assert.strictEqual(await page.evaluate(math('right')), first.answer, 'the right one is marked');
    await page.until(math('title') + ' === "Math time!"');
    const second = await quiz(page);
    assert.notStrictEqual(second.sum, first.sum);
    assert.strictEqual(await page.evaluate(PAUSED), true);

    await reply(page, second, true);
    await page.until(MODE + ' === "ok" && !' + PAUSED + ' && ' + math('title') + ' === null');
    assert.strictEqual(await page.evaluate(math('toast')), 'That\'s right! On with the video.');
    assert.ok(await page.evaluate('window.__ytmodMathTube.view().dueInSec > 200'));
    assert.deepStrictEqual(await page.evaluate('window.pageKeys'), [], 'the page saw none of the keys');
    await page.key(KEY.A);
    assert.deepStrictEqual(await page.evaluate('window.pageKeys'), [65, -65]);

    const end = Date.now() + 3000;
    const stored = () => run.modStates['math-tube'].get();
    while (Date.now() < end && stored().due) await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(stored().due, false, 'the service has the state too');
});

test('Math Tube: trying answers during "Not quite!" does nothing; a reload brings it back; the PIN skips it', { skip }, async (t) => {
    const run = await runWith(t, '', { html: WATCH_PAGE, modules: { 'math-tube': mathState({}, { due: true }) }, clock: { scale: 1, base: noon() } });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(MODE + ' === "quiz" && ' + math('title') + ' === "Math time!" && ' + PAUSED);
    const q = await quiz(page);
    await reply(page, q, false);
    q.focus = q.tiles.findIndex((x) => x !== q.answer);
    await reply(page, q, true);
    assert.deepStrictEqual(await page.evaluate('[' + MODE + ', ' + math('title') + ']'), ['quiz', 'Not quite!']);

    // Another wrong one, for a wait of 8 seconds; a reload does not shorten it.
    await page.until(math('title') + ' === "Math time!"');
    await reply(page, await quiz(page), false);
    await page.evaluate('window.beforeReload = true; location.reload(); 0');
    await page.until('!window.beforeReload && window.pageKeys && window.pageKeys.length === 0 && ' + MODE + ' === "quiz" && ' + math('title') + ' === "Not quite!" && / comes in 8 s\\.$/.test(' + math('sub') + ')');
    await page.key(KEY.ENTER);
    assert.deepStrictEqual(await page.evaluate('[' + MODE + ', ' + math('title') + ']'), ['quiz', 'Not quite!']);
    await page.until(math('title') + ' === "Math time!"', 12000);
    await page.key(KEY.DOWN);
    assert.strictEqual(await page.evaluate(FOCUS), 'Skip this question');
    await page.key(KEY.UP);
    assert.strictEqual(await page.evaluate(FOCUS), null, 'back on the answers');
    await page.key(KEY.DOWN, KEY.ENTER, KEY.d(0), KEY.d(0), KEY.d(0), KEY.d(0));
    assert.strictEqual(await page.evaluate(math('message')), 'Wrong PIN · 4 tries left');
    await page.key(...PIN);
    await page.until(MODE + ' === "ok" && ' + math('title') + ' === null && !' + PAUSED);
});

test('Math Tube: holding OK is one press, also on a TV that does not say so; the next wait is longer', { skip }, async (t) => {
    const run = await runWith(t, '', { html: WATCH_PAGE, modules: { 'math-tube': mathState({}, { due: true }) }, clock: { scale: 1, base: noon() } });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(MODE + ' === "quiz" && ' + math('title') + ' === "Math time!"');
    await reply(page, await quiz(page), false);
    assert.match(await page.evaluate(math('sub')), /The next sum comes in [34] s\.$/);
    // Held over the end of the wait and well into the next question.
    await page.hold(KEY.ENTER, 60, 100);
    assert.strictEqual(await page.evaluate(math('title')), 'Math time!', 'the next question is there, and not answered');
    await reply(page, await quiz(page), false);
    assert.match(await page.evaluate(math('sub')), /comes in [78] s\.$/);
    await page.hold(KEY.ENTER, 95, 100, false);
    assert.strictEqual(await page.evaluate(math('title')), 'Math time!');
});

test('Math Tube: a question taken away in the settings starts the video when they are closed, not behind them', { skip }, async (t) => {
    const run = await runWith(t, '', { html: WATCH_PAGE, modules: { 'math-tube': mathState({}, { due: true }) }, clock: { scale: 1, base: noon() } });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(MODE + ' === "quiz" && ' + PAUSED);
    await page.key(KEY.YELLOW, ...PIN, KEY.RIGHT);
    assert.deepStrictEqual(await page.evaluate('[' + MODE + ', ' + math('title') + ']'), ['ok', 'Math Tube settings']);
    await new Promise((r) => setTimeout(r, 1500));
    assert.strictEqual(await page.evaluate(PAUSED), true);
    await page.key(KEY.ESC);
    await page.until('!' + PAUSED + ' && ' + math('title') + ' === null');
});

test('Math Tube alone: YELLOW sets it up, with its own PIN', { skip }, async (t) => {
    const run = await runWith(t, '', { html: WATCH_PAGE, modules: { 'math-tube': null }, clock: { scale: 1, base: noon() } });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(MODE + ' === "off"');
    await page.key(KEY.YELLOW, ...PIN, ...PIN);
    assert.strictEqual(await page.evaluate(math('title')), 'Math Tube settings');
    assert.strictEqual(await page.evaluate(FOCUS), 'A question after every');
    assert.match(await page.evaluate(math('sub')), /^No questions are asked · v\d/);
    await page.key(KEY.ENTER);
    assert.match(await page.evaluate(math('sub')), /^Next question in 5 min/);
    await page.key(KEY.DOWN, KEY.RIGHT, KEY.DOWN);
    assert.strictEqual(await page.evaluate(FOCUS), 'Change PIN');
    await page.key(KEY.ESC);
    assert.strictEqual(await page.evaluate(math('title')), null);
    const saved = JSON.parse(await page.evaluate('localStorage.getItem("ytmod.mathtube.v1")'));
    assert.deepStrictEqual(saved.config, { every: 5, level: 3 });
});

test('with Screen Time: YELLOW lists both settings, and one PIN opens either', { skip }, async (t) => {
    // Screen Time is set up, Math Tube never was.
    const run = await runWith(t, '', {
        html: WATCH_PAGE, clock: { scale: 1, base: noon() },
        modules: { screentime: screenTimeState({ daily: 30 }), 'math-tube': null }
    });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(MODE + ' === "off"');
    await page.key(KEY.YELLOW);
    const rows = '[].map.call(document.querySelectorAll("#ytmod-screentime .ytmod-st-item span:first-child"), function (e) { return e.textContent; })';
    assert.deepStrictEqual(await page.evaluate(rows), ['Screen Time', 'Math Tube']);
    await page.key(KEY.ENTER, ...PIN);
    assert.strictEqual(await page.evaluate(screenTime('title')), 'Screen Time settings');
    await page.key(KEY.ESC, KEY.YELLOW, KEY.ESC);
    assert.deepStrictEqual(await page.evaluate('[' + screenTime('title') + ', ' + math('title') + ']'), [null, null], 'BACK closes the list');
    await page.key(KEY.YELLOW, KEY.DOWN, KEY.ENTER);
    assert.deepStrictEqual(await page.evaluate('[' + screenTime('title') + ', ' + math('title') + ']'), [null, 'Parent PIN']);
    await page.key(...PIN);
    assert.deepStrictEqual(await page.evaluate('[' + screenTime('title') + ', ' + math('title') + ']'), [null, 'Math Tube settings']);
    assert.ok(!(await page.evaluate(math('overlay'))).includes('Change PIN'), 'changed in Screen Time');
    await page.key(KEY.ENTER, KEY.ESC);
    assert.strictEqual(await page.evaluate(MODE), 'ok');
    const pins = await page.evaluate('["ytmod.screentime.v1", "ytmod.mathtube.v1"].map(function (k) { return JSON.stringify(JSON.parse(localStorage.getItem(k)).pin); })');
    assert.strictEqual(pins[0], pins[1]);
});

test('with Screen Time: when only Math Tube has a PIN, Screen Time asks for that one', { skip }, async (t) => {
    const run = await runWith(t, '', { html: WATCH_PAGE, modules: { screentime: null, 'math-tube': mathState() }, clock: { scale: 1, base: noon() } });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(MODE + ' === "ok"');
    await page.key(KEY.YELLOW, KEY.ENTER);
    assert.strictEqual(await page.evaluate(screenTime('title')), 'Parent PIN');
    await page.key(...PIN);
    assert.strictEqual(await page.evaluate(screenTime('title')), 'Screen Time settings');
});

test('with Screen Time: a question waits for an eye break, and stays under a lock until that is lifted', { skip }, async (t) => {
    // The break comes first (20 s), the question is 40 s away: at 50x.
    const held = await runWith(t, '', {
        html: WATCH_PAGE, clock: { scale: 50, base: noon() },
        modules: {
            screentime: screenTimeState({ breakEvery: 20, breakLen: 5 }, { sinceBreakSec: 20 * 60 - 20, lastActiveAt: noon() }),
            'math-tube': mathState({}, { sinceSec: 260 })
        }
    });
    if (!held) return;
    let page = await openPage(t, held.port);
    await page.until(ST_MODE + ' === "break"');
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepStrictEqual(await page.evaluate('[' + ST_MODE + ', ' + MODE + ']'), ['break', 'ok'], 'over a minute into the break');
    await page.until(ST_MODE + ' === "ok" && ' + MODE + ' === "quiz" && ' + PAUSED, 15000);

    // The question is up when the time for today runs out.
    const locked = await runWith(t, '', {
        html: WATCH_PAGE, clock: { scale: 10, base: noon() },
        modules: { screentime: screenTimeState({ daily: 30 }, { usedSec: 30 * 60 - 20 }), 'math-tube': mathState({}, { due: true }) }
    });
    if (!locked) return;
    page = await openPage(t, locked.port);
    await page.until(ST_MODE + ' === "locked" && ' + MODE + ' === "quiz"');
    const top = '(function () { var e = document.elementFromPoint(innerWidth / 2, innerHeight / 2); while (e && !/^ytmod-/.test(e.id)) e = e.parentNode; return e && e.id; })()';
    await page.until(top + ' === "ytmod-screentime"');
    assert.strictEqual(await page.evaluate(ST_FOCUS), '+5 minutes');
    // Under the lock Math Tube's settings could not be used, so there is no list.
    await page.key(KEY.YELLOW);
    assert.strictEqual(await page.evaluate(screenTime('title')), 'Parent PIN');
    await page.key(KEY.ESC);
    await page.key(KEY.DOWN, KEY.ENTER, ...PIN);
    await page.until(ST_MODE + ' === "ok" && ' + top + ' === "ytmod-mathtube"');
    await new Promise((r) => setTimeout(r, 700));
    assert.strictEqual(await page.evaluate(PAUSED), true, 'more time is not an answer');
    await reply(page, await quiz(page), true);
    await page.until(MODE + ' === "ok" && !' + PAUSED);
    assert.deepStrictEqual(await page.evaluate('window.pageKeys'), []);
});
