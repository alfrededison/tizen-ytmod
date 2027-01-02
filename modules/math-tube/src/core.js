/* Math Tube core: when a question is due and what it is, with no DOM, an
 * injected clock and injected randomness.
 *
 * tick() is called about once a second and answers with the mode the UI must
 * show:
 *
 *   off   not allowed to do anything yet: nothing is asked
 *   ok    watching; dueInSec is null when no question is coming
 *   quiz  questions are up until config.count of them are answered right (or a
 *         parent skips them)
 *
 * That a question is due, and how many were answered, is part of the saved
 * state, so closing YouTube is not a way past it. Which question it is, is not
 * saved.
 *
 * Plain ES5: this file is concatenated into the injected module and is also
 * required as-is by the Node tests.
 */
(function (MT) {
    'use strict';

    // In the built module base.js comes first; the Node tests require this file alone.
    var base = MT.base || require('../../shared/base.js').base;
    var num = base.num;
    var oneOf = base.oneOf;

    var EVERY = [0, 5, 10, 15, 20, 30, 45];
    var COUNT = [1, 2, 3, 5, 10];
    var LEVEL = [1, 2, 3, 4, 5];
    var CHOICES = 4;
    // How many of the last sums are not asked again. The easiest level has 99.
    var NO_REPEAT = 20;
    // Seconds until the next question after the first wrong answer, the second
    // in a row, ...: time to read the right one, and no fun for who just guesses.
    var WAIT = [4, 8, 16, 30];

    // A longer gap between two ticks is the TV sleeping or the page hanging,
    // not viewing time.
    var MAX_GAP_MS = 15000;

    // ---- questions ----------------------------------------------------------------

    // random: like Math.random. Whole number from `from` to `to`, both included.
    function between(random, from, to) {
        return from + Math.floor(random() * (to - from + 1));
    }

    function add(random, max) {
        var sum = between(random, 2, max);
        var a = between(random, 1, sum - 1);
        return { a: a, op: '+', b: sum - a, answer: sum };
    }

    function subtract(random, max) {
        var a = between(random, 2, max);
        var b = between(random, 1, a);
        return { a: a, op: '-', b: b, answer: a - b };
    }

    function multiply(random, maxA) {
        var a = between(random, 2, maxA);
        var b = between(random, 2, 9);
        return { a: a, op: '*', b: b, answer: a * b };
    }

    function divide(random, maxAnswer) {
        var m = multiply(random, maxAnswer);
        return { a: m.answer, op: '/', b: m.b, answer: m.a };
    }

    // level -> the kinds of sums in it, each as likely as the others.
    var KINDS = {
        1: [[add, 10], [subtract, 10]],
        2: [[add, 20], [subtract, 20]],
        3: [[add, 100], [subtract, 100]],
        4: [[add, 100], [subtract, 100], [multiply, 9], [divide, 9]],
        5: [[add, 1000], [subtract, 1000], [multiply, 99], [divide, 99]]
    };

    // Wrong answers a child could really come to: a little off, a ten (or
    // hundred) off, one row off in the table.
    function wrongAnswers(random, q) {
        var near = [1, 2, 3];
        if (q.answer >= 20) near.push(10);
        if (q.answer >= 200) near.push(100);
        if (q.op === '*') near.push(q.a, q.b);
        var pool = [];
        for (var i = 0; i < near.length; i++) {
            var both = [q.answer - near[i], q.answer + near[i]];
            for (var k = 0; k < 2; k++) {
                if (both[k] >= 0 && pool.indexOf(both[k]) === -1) pool.push(both[k]);
            }
        }
        var out = [];
        while (out.length < CHOICES - 1) out.push(pool.splice(between(random, 0, pool.length - 1), 1)[0]);
        return out;
    }

    // -> { a, op: '+' | '-' | '*' | '/', b, answer, choices: [4 numbers] }
    function makeQuestion(level, random) {
        var kinds = KINDS[level];
        var kind = kinds[between(random, 0, kinds.length - 1)];
        var q = kind[0](random, kind[1]);
        q.choices = wrongAnswers(random, q);
        q.choices.splice(between(random, 0, CHOICES - 1), 0, q.answer);
        return q;
    }

    function sameSum(p, q) { return p.a === q.a && p.op === q.op && p.b === q.b; }

    // ---- state ----------------------------------------------------------------------

    function sanitize(x) {
        var s = {
            v: 1,
            savedAt: 0,
            config: { every: 0, count: 1, level: 2 },
            sinceSec: 0,        // viewing time since the last question
            due: false,
            solved: 0,          // right answers since it is due
            wrongs: 0,          // wrong answers in a row
            hints: 0            // how often the "press YELLOW" hint was shown
        };
        if (!x || typeof x !== 'object') return s;
        var c = x.config || {};
        s.config.every = oneOf(EVERY, c.every, s.config.every);
        s.config.count = oneOf(COUNT, c.count, s.config.count);
        s.config.level = oneOf(LEVEL, c.level, s.config.level);
        s.savedAt = num(x.savedAt);
        s.sinceSec = num(x.sinceSec);
        s.due = x.due === true && s.config.every > 0;
        s.solved = s.due ? Math.floor(num(x.solved)) : 0;
        s.wrongs = Math.floor(num(x.wrongs));
        s.hints = num(x.hints);
        return s;
    }

    // opts: { state: a saved state or null, random: default Math.random }
    function create(opts) {
        opts = opts || {};
        var s = sanitize(opts.state);
        var random = opts.random || Math.random;
        var lastTick = 0;
        var event = false;
        var current = null;
        var asked = [];         // the last sums, `current` included

        function touch(now) {
            s.savedAt = now;
            event = true;
        }

        // The next one starts a whole interval from now.
        function startOver(now) {
            s.due = false;
            s.sinceSec = 0;
            s.solved = 0;
            s.wrongs = 0;
            touch(now);
        }

        // env: { on: false while there is no parent PIN, visible: boolean, held: true while something else has the
        //        screen, and no question may come up }
        function tick(now, env) {
            var gap = lastTick ? Math.max(0, Math.min(now - lastTick, MAX_GAP_MS)) / 1000 : 0;
            lastTick = now;
            if (env.on === false) return { mode: 'off', dueInSec: null };
            if (!s.config.every) return { mode: 'ok', dueInSec: null };
            if (!s.due) {
                if (env.held) return { mode: 'ok', dueInSec: null };
                if (gap > 0 && env.visible !== false) {
                    s.sinceSec += gap;
                    s.savedAt = now;
                }
                var left = s.config.every * 60 - s.sinceSec;
                if (left > 0) return { mode: 'ok', dueInSec: left };
                s.due = true;
                nextQuestion();
                touch(now);
            }
            return { mode: 'quiz', dueInSec: 0 };
        }

        function wasAsked(q) {
            for (var i = 0; i < asked.length; i++) if (sameSum(asked[i], q)) return true;
            return false;
        }

        function nextQuestion() {
            do { current = makeQuestion(s.config.level, random); } while (wasAsked(current));
            asked.push(current);
            if (asked.length > NO_REPEAT) asked.shift();
        }

        function question() {
            if (!current) nextQuestion();
            return current;
        }

        // Right answers still needed. At least one: a parent stepping through
        // smaller counts must not end the questions that way.
        function toGo() { return Math.max(1, s.config.count - s.solved); }

        // Whether choice `index` of question() is right; then the next question
        // is there, or after the last one the video may go on. After a wrong one
        // the question stays until nextQuestion(), which is for waitSec() later.
        function answer(index, now) {
            var q = question();
            if (q.choices[index] !== q.answer) {
                s.wrongs++;
                touch(now);
                return false;
            }
            if (toGo() === 1) {
                startOver(now);
                return true;
            }
            s.solved++;
            s.wrongs = 0;
            nextQuestion();
            touch(now);
            return true;
        }

        function setConfig(patch, now) {
            var merged = { every: s.config.every, count: s.config.count, level: s.config.level };
            for (var k in patch) merged[k] = patch[k];
            var before = s.config;
            s.config = sanitize({ config: merged }).config;
            if (s.config.level !== before.level) nextQuestion();
            // Stepping through the intervals must not bring a question up because
            // one on the way is shorter than the time already watched.
            if (s.config.every !== before.every) startOver(now);
            else touch(now);
        }

        return {
            tick: tick,
            question: question,
            nextQuestion: nextQuestion,
            answer: answer,
            toGo: toGo,
            waitSec: function () { return WAIT[Math.min(s.wrongs, WAIT.length) - 1] || 0; },
            // Viewing time until the next question, also while it stands still;
            // null when none is coming.
            leftSec: function () { return s.config.every ? Math.max(0, s.config.every * 60 - s.sinceSec) : null; },
            skip: startOver,
            setConfig: setConfig,
            config: function () { return s.config; },
            hintShown: function (now) { s.hints++; touch(now); },
            hints: function () { return s.hints; },
            // True once after anything but plain viewing time, which is saved
            // on the caller's own schedule.
            takeEvent: function () { var e = event; event = false; return e; },
            state: function () { return s; }
        };
    }

    MT.core = { create: create, sanitize: sanitize, makeQuestion: makeQuestion, EVERY: EVERY, COUNT: COUNT, LEVEL: LEVEL };
})(typeof __ST !== 'undefined' ? __ST : module.exports);
