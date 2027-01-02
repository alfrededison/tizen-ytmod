/* Math Tube controller: ticks the core once a second and puts the question
 * on the screen. Saving, menus, the PIN pad and the keys are in
 * shared/shell.js, the same as Screen Time's.
 *
 * The host object the service leaves is window.__ytmodMathHost; it fetches the
 * state with window.__ytmodMathTube.takeDirty().
 *
 * Next to Screen Time: that one is injected first and drawn one layer above,
 * so its screens cover ours and get the keys; no question comes up while it
 * has the screen, or while it lets the last video finish.
 */
(function (MT) {
    'use strict';

    var STORAGE_KEY = 'ytmod.mathtube.v1';
    var SAVE_EVERY_TICKS = 30;
    // OK does nothing this long after a new question takes the place of another:
    // a second press meant for the last one would answer it unread.
    var SETTLE_MS = 700;
    // How long the full progress bar is shown before the video goes on.
    var FINISH_MS = 1200;
    // The other built-in module, modules/screentime.
    var SCREEN_TIME = '__ytmodScreenTime';

    function start(win) {
        if (win.__ytmodMathTube) return;
        var doc = win.document;
        var host = win.__ytmodMathHost || {};
        var core = MT.core;
        var yt = MT.yt;
        var countdown = MT.shell.countdown;

        var shell = MT.shell.create(win, {
            name: 'Math Tube',
            host: host,
            storageKey: STORAGE_KEY,
            strings: MT.strings,
            needsPin: true,
            // Below Screen Time's card, which may be up at the same time.
            ui: { id: 'ytmod-mathtube', layer: 1, noticeTop: 14.5, figure: MT.calculator },
            step: step,
            settingsScreen: settingsScreen
        });
        var t = shell.t;
        var now = shell.now;
        var model = core.create({ state: MT.base.newer(shell.readLocal(), host.seed) });
        shell.use(model);

        var view = { mode: 'off', dueInSec: null };
        // { q: the question, index, ticks: seconds left } while a wrong answer is
        // shown, with the right one next to it. Reopening YouTube starts the wait
        // over, with some other sum solved: which one it was is not saved. One
        // more, because the first step comes at once.
        var wrong = model.waitSec() ? { q: model.question(), index: -1, ticks: model.waitSec() + 1 } : null;
        // { q: the question } after the last right answer of several, while the
        // full bar is shown. The model is done with them by then.
        var finished = null;
        var settling = null;    // the timer of SETTLE_MS
        var pausedByUs = false;
        var ticks = 0;

        // Screen Time's mode, or null without it.
        function screenTimeMode() {
            try { return win[SCREEN_TIME].view().mode; } catch (e) { return null; }
        }

        // ---- screens ------------------------------------------------------------

        function settingsScreen() {
            shell.push(shell.menu({
                title: function () { return t('settingsTitle'); },
                sub: function () {
                    var left = model.leftSec();
                    var next = view.mode === 'quiz' ? t('waiting')
                        : left === null ? t('noneComing')
                            : t('nextIn', { n: MT.shell.minutesUp(left) });
                    return next + ' · v' + MT.VERSION;
                },
                hint: t('settingsHint'),
                back: shell.pop,
                items: function () {
                    return [
                        shell.option('optEvery', 'every', core.EVERY, function (n) { return t('min', { n: n }); }),
                        shell.option('optCount', 'count', core.COUNT, String),
                        shell.option('optLevel', 'level', core.LEVEL, function (n) { return t('level' + n); })
                    ];
                }
            }));
        }

        function settle() {
            win.clearTimeout(settling);
            settling = win.setTimeout(function () { settling = null; }, SETTLE_MS);
        }

        function finish(q) {
            finished = { q: q };
            win.setTimeout(shell.guarded(function () {
                finished = null;
                shell.step();
            }), FINISH_MS);
        }

        // The question on the screen. The model may have another one already:
        // a parent can change the difficulty while a wrong answer is shown.
        function shownQuestion() { return (wrong || finished || { q: model.question() }).q; }

        function sumText(q) {
            var sign = { '+': '+', '-': '−', '*': t('times'), '/': t('divided') }[q.op];
            return q.a + ' ' + sign + ' ' + q.b + ' = ' + (wrong || finished ? q.answer : '?');
        }

        // The answers in a line, and the rows below it.
        function quizScreen() {
            var tile = 0;
            var onTiles = true;
            var cheer = false;      // the last answer was right, and there is another question
            var rows = shell.menu({
                hero: function () {
                    return { tone: wrong ? 'soon' : 'calm', mood: wrong ? 'hurry' : 'happy', frac: 1, big: sumText(shownQuestion()) };
                },
                title: function () { return t(wrong ? 'wrongTitle' : finished ? 'finished' : cheer ? 'rightNext' : 'quizTitle'); },
                sub: function () {
                    if (wrong) return t('wrongSub', { n: wrong.ticks });
                    return t(finished ? 'finishedSub' : model.toGo() > 1 ? 'quizSubMany' : 'quizSub');
                },
                items: function () {
                    return [
                        { label: t(model.toGo() > 1 && !finished ? 'skipMany' : 'skip'), value: t('parentPin'), run: function () { shell.askPin(function () { model.skip(now()); shell.commit(); }); } },
                        { label: t('settings'), value: t('parentPin'), run: shell.openSettings },
                        { label: t('exit'), run: function () { shell.save(); yt.exitApp(win); } }
                    ];
                }
            });

            function pick() {
                if (wrong || settling) return;
                var q = model.question();
                var last = model.toGo() === 1;
                cheer = model.answer(tile, now());
                if (!cheer) {
                    wrong = { q: q, index: tile, ticks: model.waitSec() };
                    shell.save();
                } else if (!last) {
                    settle();
                    shell.commit();
                } else if (model.config().count > 1) {
                    finish(q);
                    shell.commit();
                } else {
                    shell.commit();
                    shell.ui.toast(t('right'), 4000);
                }
            }

            return {
                describe: function () {
                    var d = rows.describe();
                    var q = shownQuestion();
                    var count = model.config().count;
                    if (count > 1) d.progress = { done: finished ? count : count - model.toGo(), count: count };
                    // Here and not above: YouTube may set its language after this screen is made.
                    d.hint = t('quizHint');
                    d.tiles = [];
                    for (var i = 0; i < q.choices.length; i++) {
                        var mark = !wrong && !finished ? '' : q.choices[i] === q.answer ? 'right' : wrong && i === wrong.index ? 'wrong' : '';
                        d.tiles.push({ label: String(q.choices[i]), mark: mark });
                    }
                    d.tileFocus = onTiles ? tile : -1;
                    if (onTiles) d.focus = -1;
                    return d;
                },
                key: function (k) {
                    if (finished) return;
                    if (!onTiles) {
                        if (k === 'up' && rows.focus === 0) onTiles = true;
                        else rows.key(k);
                    } else if (k === 'left') tile = Math.max(0, tile - 1);
                    else if (k === 'right') tile = Math.min(model.question().choices.length - 1, tile + 1);
                    else if (k === 'down') onTiles = false;
                    else if (k === 'ok') pick();
                }
            };
        }

        // The countdown in the corner for the last minute before a question.
        function counterCard() {
            var left = view.dueInSec;
            if (view.mode !== 'ok' || left === null || left > 60) return null;
            return { tone: 'calm', mood: 'happy', frac: left / 60, caption: t('capSoon'), big: countdown(left), pop: left <= 10 };
        }

        // ---- the loop -------------------------------------------------------------

        function step() {
            var other = screenTimeMode();
            var held = other === 'locked' || other === 'break' || other === 'grace';
            view = model.tick(now(), {
                on: shell.ready(),
                visible: doc.visibilityState !== 'hidden',
                held: held
            });
            if (wrong && --wrong.ticks <= 0) {
                wrong = null;
                model.nextQuestion();
                settle();
            }
            if (view.mode === 'quiz') {
                if (!shell.base()) shell.setBase(quizScreen());
                enforce();
            } else if (!finished) {
                shell.setBase(null);
                wrong = null;
                // Not behind settings a parent has open, or under Screen Time's lock.
                if (pausedByUs && !shell.isOpen() && !held) {
                    pausedByUs = false;
                    yt.resume(doc);
                }
            }

            if (model.takeEvent() || ++ticks % SAVE_EVERY_TICKS === 0) shell.save();
            shell.refresh();
            shell.ui.timer(counterCard());
        }

        // YouTube starts the next video on its own, and Screen Time the current
        // one after a break; keep it stopped while a question is up.
        function enforce() {
            if ((view.mode === 'quiz' || finished) && yt.pauseAll(doc)) pausedByUs = true;
        }

        // ---- start --------------------------------------------------------------------

        shell.listen();
        shell.settingsEntry('mathtube', function () { return { title: 'Math Tube', summary: t('entrySummary') }; });

        win.__ytmodMathTube = {
            version: MT.VERSION,
            takeDirty: shell.takeDirty,
            openSettings: shell.openNow,
            view: function () { return view; }
        };

        shell.save();
        shell.step();
        win.setInterval(shell.step, Math.max(16, Math.round(1000 / shell.scale)));
        win.setInterval(shell.guarded(enforce), 500);
        win.setTimeout(shell.guarded(function () {
            // With Screen Time there, its own hint says what to press.
            if (win[SCREEN_TIME] || shell.ready() || model.hints() >= 3) return;
            model.hintShown(now());
            shell.save();
            shell.ui.toast(t('hintSetup'), 9000);
        }), 3000);
    }

    MT.main = { start: start };
    if (typeof window !== 'undefined' && window.document) start(window);
})(typeof __ST !== 'undefined' ? __ST : module.exports);
