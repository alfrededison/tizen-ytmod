'use strict';

// The built Math Tube in a real page, alone and next to the built Screen Time:
// that it stops the video until the right answer, keeps keys from the page,
// and that the two never fight over the screen, the keys or the PIN.

const test = require('node:test');
const assert = require('node:assert');
const { CHROME, WATCH_PAGE, runWith, openPage, noon, savedPin, screenTimeState, KEY } = require('./lib/chromium');

const skip = !CHROME && 'no Chromium found';
const PIN = [1, 2, 3, 4].map(KEY.d);
// The parts of the progress bar: done, now, or '' for still to come.
const BAR = '[].map.call(document.querySelectorAll("#ytmod-mathtube .ytmod-st-step"), function (e) { return e.className.replace(/ytmod-st-step ?|ytmod-st-/g, ""); })';
// How many parts of it are moving.
const BOUNCING = '[].filter.call(document.querySelectorAll("#ytmod-mathtube .ytmod-st-step"), function (e) { return e.getAnimations().length; }).length';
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Longer than OK does nothing after a new question.
const settled = () => sleep(800);

// Moves to the answer (or away from it) and presses OK, `times` times.
async function reply(page, q, right, times = 1) {
    await settled();
    const to = right ? q.tiles.indexOf(q.answer) : q.tiles.findIndex((x) => x !== q.answer);
    const steps = Math.abs(to - q.focus);
    await page.key(...Array(steps).fill(to > q.focus ? KEY.RIGHT : KEY.LEFT), ...Array(times).fill(KEY.ENTER));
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
    assert.deepStrictEqual(await page.evaluate(BAR), [], 'no progress bar for a single question');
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

test('Math Tube: with several questions each time the video goes on after the last one', { skip }, async (t) => {
    const run = await runWith(t, '', { html: WATCH_PAGE, modules: { 'math-tube': mathState({ count: 3 }, { due: true, solved: 1 }) }, clock: { scale: 1, base: noon() } });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(MODE + ' === "quiz" && ' + PAUSED);
    assert.strictEqual(await page.evaluate(math('sub')), 'Pick the right answer to fill up the bar.');
    assert.deepStrictEqual(await page.evaluate(BAR), ['done', 'now', ''], 'one was answered before YouTube was opened again');
    const parts = await page.evaluate('[].map.call(document.querySelectorAll("#ytmod-mathtube .ytmod-st-step"), function (e) { var r = e.getBoundingClientRect(), s = getComputedStyle(e); return { w: r.width, h: r.height, color: s.backgroundColor, border: s.borderTopColor }; })');
    for (const p of parts) assert.ok(p.w > 50 && p.h > 5, 'big enough to see: ' + JSON.stringify(p));
    assert.notStrictEqual(parts[0].color, parts[1].color, 'a filled part looks different');
    assert.notStrictEqual(parts[1].border, parts[2].border, 'and so does the current one');
    assert.strictEqual(await page.evaluate(BOUNCING), 0, 'nothing was answered just now');
    await page.key(KEY.DOWN);
    assert.strictEqual(await page.evaluate(FOCUS), 'Skip these questions');
    await page.key(KEY.UP);
    const first = await quiz(page);
    await reply(page, first, true);
    assert.strictEqual(await page.evaluate(math('title')), 'That\'s right! Next one:');
    assert.strictEqual(await page.evaluate(math('sub')), 'Pick the right answer and the video goes on.');
    assert.deepStrictEqual(await page.evaluate(BAR), ['done', 'done', 'now']);
    assert.strictEqual(await page.evaluate(math('toast')), null, 'the video does not go on yet');
    assert.deepStrictEqual(await page.evaluate('[' + MODE + ', ' + PAUSED + ']'), ['quiz', true]);
    const second = await quiz(page);
    assert.notStrictEqual(second.sum, first.sum);
    // The full bar for a moment; keys pressed meanwhile are still ours.
    await reply(page, second, true, 2);
    assert.deepStrictEqual(await page.evaluate('[' + math('title') + ', ' + math('overlay .ytmod-st-big') + ', ' + math('right') + ', ' + PAUSED + ']'),
        ['All done!', second.sum.replace('?', second.answer), second.answer, true]);
    assert.deepStrictEqual(await page.evaluate(BAR), ['done', 'done', 'done']);
    assert.strictEqual(JSON.parse(await page.evaluate('localStorage.getItem("ytmod.mathtube.v1")')).due, false, 'leaving now does not bring them back');
    await page.until(MODE + ' === "ok" && !' + PAUSED + ' && ' + math('title') + ' === null');
    assert.deepStrictEqual(await page.evaluate('window.pageKeys'), []);
});

test('Math Tube: pressing OK twice does not answer the next question; the bar bounces on when the screen is drawn again', { skip }, async (t) => {
    const run = await runWith(t, '', { html: WATCH_PAGE, modules: { 'math-tube': mathState({ count: 10 }, { due: true }) }, clock: { scale: 1, base: noon() } });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(MODE + ' === "quiz" && ' + PAUSED);
    const done = '(' + BAR + ').filter(function (x) { return x === "done"; }).length';
    for (let i = 1; i <= 4; i++) {
        await reply(page, await quiz(page), true, 2);
        assert.deepStrictEqual(await page.evaluate('[' + math('title') + ', ' + done + ']'), ['That\'s right! Next one:', i]);
    }
    await reply(page, await quiz(page), true);
    await page.key(KEY.DOWN);
    assert.strictEqual(await page.evaluate(BOUNCING), 1);
    await page.key(KEY.UP);

    // Nor does a press that comes just as "Not quite!" ends.
    await reply(page, await quiz(page), false);
    await page.until(math('title') + ' === "Math time!"');
    await page.key(KEY.ENTER);
    assert.deepStrictEqual(await page.evaluate('[' + math('title') + ', ' + done + ']'), ['Math time!', 5]);
});

test('Math Tube: another difficulty leaves a wrong answer on the screen as it is; the hint follows YouTube\'s language', { skip }, async (t) => {
    const run = await runWith(t, '', { html: WATCH_PAGE, modules: { 'math-tube': mathState({}, { due: true, wrongs: 1 }) }, clock: { scale: 1, base: noon() } });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(math('title') + ' === "Math time!"', 12000);
    const shown = '[' + math('title') + ', ' + math('overlay .ytmod-st-big') + ', ' + math('right') + ', ' + math('wrong') + ']';
    await reply(page, await quiz(page), false);
    const before = await page.evaluate(shown);
    await page.key(KEY.YELLOW, ...PIN, KEY.DOWN, KEY.DOWN, KEY.RIGHT, KEY.ESC);
    assert.strictEqual(JSON.parse(await page.evaluate('localStorage.getItem("ytmod.mathtube.v1")')).config.level, 3);
    assert.deepStrictEqual(await page.evaluate(shown), before);
    assert.strictEqual(before[0], 'Not quite!');

    await page.evaluate('document.documentElement.lang = "vi"; 0');
    await page.until(math('title') + ' === "Chưa đúng rồi!"');
    assert.match(await page.evaluate(math('overlay')), /OK trả lời/);
});

const TITLES = '[' + screenTime('title') + ', ' + math('title') + ']';
const rowsOf = (root) => '[].map.call(document.querySelectorAll("#ytmod-' + root + ' .ytmod-st-item"), function (e) { return [].map.call(e.children, function (c) { return c.textContent; }).filter(Boolean).join(": "); })';
const NEW_PIN = [9, 8, 7, 6].map(KEY.d);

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

test('Math Tube alone: YELLOW lists it and the parent PIN; without one, choosing it starts with that', { skip }, async (t) => {
    const run = await runWith(t, '', { html: WATCH_PAGE, modules: { 'math-tube': null }, clock: { scale: 1, base: noon() } });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(MODE + ' === "off"');
    await page.key(KEY.YELLOW);
    assert.deepStrictEqual(await page.evaluate(rowsOf('mathtube')), ['Math Tube: parent PIN', 'Parent PIN: not set']);
    await page.key(KEY.ENTER, ...PIN, ...PIN);
    assert.strictEqual(await page.evaluate(math('title')), 'Math Tube settings');
    assert.match(await page.evaluate(math('sub')), /^No questions are asked · v\d/);
    await page.key(KEY.ENTER);
    assert.match(await page.evaluate(math('sub')), /^Next question in 5 min/);
    await page.key(KEY.DOWN, KEY.RIGHT, KEY.DOWN, KEY.RIGHT);
    assert.deepStrictEqual(await page.evaluate(rowsOf('mathtube')), ['A question after every: 5 min', 'Questions each time: 2', 'Difficulty: 3 · + − up to 100'], 'no PIN in here');
    await page.key(KEY.ESC);
    assert.strictEqual(await page.evaluate(math('title')), null);
    const saved = JSON.parse(await page.evaluate('localStorage.getItem("ytmod.mathtube.v1")'));
    assert.deepStrictEqual(saved.config, { every: 5, count: 2, level: 3 });
});

test('Math Tube alone: a PIN changed elsewhere since counts, and wrong tries count together with the launcher\'s', { skip }, async (t) => {
    const run = await runWith(t, '', {
        html: WATCH_PAGE, clock: { scale: 1, base: noon() }, syncMs: 600000,
        modules: { 'math-tube': mathState({}, { pinAt: 1000 }) },
        prepare: ({ parentPin }) => {
            assert.strictEqual(parentPin.set('9876'), true);
            assert.strictEqual(parentPin.verify('1234').status, 403);
        }
    });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(MODE + ' === "ok"');
    await page.key(KEY.YELLOW, KEY.ENTER, ...PIN);
    assert.strictEqual(await page.evaluate(math('message')), 'Wrong PIN · 3 tries left');
    // At once, not with the next regular fetch: YouTube may be left right now.
    const end = Date.now() + 2000;
    while (Date.now() < end && run.parentPin.record().pinFails !== 2) await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(run.parentPin.record().pinFails, 2, 'the launcher knows already');
    await page.key(...NEW_PIN);
    assert.strictEqual(await page.evaluate(math('title')), 'Math Tube settings');
});

test('Math Tube alone: the PIN and the wrong tries in YouTube\'s storage are enough, should the service have lost them', { skip }, async (t) => {
    const run = await runWith(t, '', { html: WATCH_PAGE, modules: { 'math-tube': null }, clock: { scale: 1, base: noon() }, syncMs: 600000 });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(MODE + ' === "off"');
    await page.key(KEY.YELLOW, KEY.ENTER, ...PIN, ...PIN, KEY.ESC, KEY.YELLOW, KEY.ENTER, ...Array(4).fill(KEY.d(0)), ...Array(4).fill(KEY.d(0)));
    assert.strictEqual(await page.evaluate(math('message')), 'Wrong PIN · 3 tries left');
    const end = Date.now() + 2000;
    while (Date.now() < end && run.parentPin.record().pinFails !== 2) await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(run.modStates['math-tube'].save('{}'), true);
    assert.strictEqual(run.parentPin.has(), false);

    await page.evaluate('location.reload(); 0');
    await page.until('window.pageKeys && window.pageKeys.length === 0 && ' + MODE + ' === "ok" && ' + math('title') + ' === null');
    await page.key(KEY.YELLOW, KEY.ENTER, ...Array(4).fill(KEY.d(0)));
    assert.strictEqual(await page.evaluate(math('message')), 'Wrong PIN · 2 tries left');
});

test('with Screen Time: YELLOW lists both settings and the PIN, and the one PIN opens either', { skip }, async (t) => {
    // Screen Time is set up, Math Tube never was.
    const run = await runWith(t, '', {
        html: WATCH_PAGE, clock: { scale: 1, base: noon() },
        modules: { screentime: screenTimeState({ daily: 30 }), 'math-tube': null }
    });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(MODE + ' === "ok"');
    assert.strictEqual(await page.evaluate('window.__ytmodMathTube.view().dueInSec'), null, 'there is a PIN, but it asks nothing yet');
    await page.key(KEY.YELLOW);
    assert.deepStrictEqual(await page.evaluate(rowsOf('screentime')), ['Screen Time: parent PIN', 'Math Tube: parent PIN', 'Parent PIN: change']);
    await page.key(KEY.ENTER, ...PIN);
    assert.strictEqual(await page.evaluate(screenTime('title')), 'Screen Time settings');
    assert.ok(!(await page.evaluate(screenTime('overlay'))).includes('PIN'));
    await page.key(KEY.ESC, KEY.YELLOW, KEY.DOWN, KEY.ENTER, KEY.ESC);
    assert.deepStrictEqual(await page.evaluate(TITLES), ['Settings', null], 'BACK on the pad: the list again');
    await page.key(KEY.ESC);
    assert.deepStrictEqual(await page.evaluate(TITLES), [null, null], 'BACK closes the list');
    await page.key(KEY.YELLOW, KEY.DOWN, KEY.ENTER, ...PIN);
    assert.deepStrictEqual(await page.evaluate(TITLES), [null, 'Math Tube settings']);

    // The list over settings that are open: choosing them again works as well.
    await page.key(KEY.YELLOW, KEY.DOWN, KEY.ENTER, ...PIN);
    assert.deepStrictEqual(await page.evaluate(TITLES), [null, 'Math Tube settings']);
    await page.key(KEY.ENTER, KEY.ESC);
    assert.ok(await page.evaluate('window.__ytmodMathTube.view().dueInSec > 200'));

    // Another PIN, after the old one; then only that one counts, everywhere.
    await page.key(KEY.YELLOW, KEY.DOWN, KEY.DOWN, KEY.ENTER);
    assert.strictEqual(await page.evaluate(screenTime('title')), 'Parent PIN');
    await page.key(...PIN);
    assert.strictEqual(await page.evaluate(screenTime('title')), 'Choose a 4-digit parent PIN');
    await page.key(...NEW_PIN, ...NEW_PIN);
    assert.strictEqual(await page.evaluate(screenTime('title')), 'Settings', 'back on the list');
    await page.key(KEY.UP, KEY.ENTER, ...PIN);
    assert.strictEqual(await page.evaluate(screenTime('message')), 'Wrong PIN · 4 tries left');
    await page.key(...NEW_PIN);
    assert.deepStrictEqual(await page.evaluate(TITLES), [null, 'Math Tube settings']);
    await page.until('JSON.parse(localStorage.getItem("ytmod.mathtube.v1")).pin.hash === JSON.parse(localStorage.getItem("ytmod.screentime.v1")).pin.hash');
    assert.strictEqual(await page.evaluate(math('title')), 'Math Tube settings', 'still open');
    assert.strictEqual(run.parentPin.verify('9876').ok, true, 'in the launcher as well');
});

test('with Screen Time: a "choose a PIN" pad left open in Math Tube does not replace the PIN chosen in the list', { skip }, async (t) => {
    const run = await runWith(t, '', { html: WATCH_PAGE, modules: { screentime: null, 'math-tube': null }, clock: { scale: 1, base: noon() } });
    if (!run) return;
    const page = await openPage(t, run.port);
    await page.until(MODE + ' === "off"');
    // Opened from YouTube's own settings; all but the last digit of 7777, twice.
    await page.evaluate('window.__ytmodMathTube.openSettings(); 0');
    await page.key(...Array(7).fill(KEY.d(7)));
    assert.strictEqual(await page.evaluate(math('title')), 'Enter the PIN again');
    await page.key(KEY.YELLOW, KEY.ENTER, ...PIN, ...PIN);
    assert.strictEqual(await page.evaluate(screenTime('title')), 'Screen Time settings');
    await page.key(KEY.ESC, KEY.d(7));
    await page.until(math('title') + ' === null && ' + MODE + ' === "ok"');
    await page.key(KEY.YELLOW, KEY.DOWN, KEY.ENTER, ...PIN);
    assert.strictEqual(await page.evaluate(math('title')), 'Math Tube settings');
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
