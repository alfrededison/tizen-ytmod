/* Screen Time controller: ticks the core once a second and turns its answer
 * into screens. Saving, menus, the PIN pad and the keys are in shared/shell.js.
 *
 * The host object the service leaves is window.__ytmodHost; it fetches the
 * state with window.__ytmodScreenTime.takeDirty().
 */
(function (ST) {
    'use strict';

    var STORAGE_KEY = 'ytmod.screentime.v1';
    var LAUNCH_KEY = 'ytmod.screentime.launch';
    var SAVE_EVERY_TICKS = 30;
    // How long "5 minutes" and the reason for the grace stay up. Counted in ticks
    // (seconds), not by the clock, which someone may set back meanwhile.
    var HEADS_UP_TICKS = 8;
    // The other built-in module, modules/math-tube.
    var MATH_TUBE = '__ytmodMathTube';
    var MATH_TUBE_STORAGE = 'ytmod.mathtube.v1';

    function start(win) {
        if (win.__ytmodScreenTime) return;
        var doc = win.document;
        var host = win.__ytmodHost || {};
        var core = ST.core;
        var yt = ST.yt;
        var minutesUp = ST.shell.minutesUp;
        var clock = ST.shell.clock;
        var countdown = ST.shell.countdown;

        var shell = ST.shell.create(win, {
            name: 'Screen Time',
            host: host,
            storageKey: STORAGE_KEY,
            strings: ST.strings,
            ui: { id: 'ytmod-screentime' },
            step: step,
            settingsScreen: settingsScreen,
            syncPin: syncPin
        });
        var ui = shell.ui;
        var t = shell.t;
        var now = shell.now;
        var save = shell.save;
        var commit = shell.commit;
        var guarded = shell.guarded;
        var push = shell.push;
        var pop = shell.pop;
        var menu = shell.menu;
        var option = shell.option;
        var askPin = shell.askPin;

        // One id per start of the app; a reload inside the app keeps it, so a
        // session without a limit lasts until the app is closed.
        function launchId() {
            if (host.launchId) return String(host.launchId);
            try {
                var id = win.sessionStorage.getItem(LAUNCH_KEY);
                if (!id) {
                    id = shell.realStart + '-' + Math.floor(Math.random() * 1e9);
                    win.sessionStorage.setItem(LAUNCH_KEY, id);
                }
                return id;
            } catch (e) { return 'page-' + shell.realStart; }
        }

        var model = core.create({ state: core.pickNewer(shell.readLocal(), host.seed), launchId: launchId() });
        shell.use(model);

        var view = { mode: 'off' };
        var blocking = false;
        var blockedBy = null;   // the mode of the limit screen that is, or just was, up
        var pausedByUs = false;
        var ticks = 0;
        var headsUp = 0;        // ticks "5 minutes" still has to be on screen
        var graceTicks = 0;     // ticks since the grace began, 0 outside one
        var graceTotal = 0;     // the longest the grace has been, for the rim

        // ---- the countdown card ---------------------------------------------------

        // What the card in the corner shows right now (see ui.timer), or null.
        // It follows the view, not the moment a warning fired, so it is also
        // right after a restart in the middle of a last minute.
        function counterCard() {
            if (view.mode === 'grace') {
                graceTicks++;
                graceTotal = Math.max(graceTotal, view.graceSec);
                // Said at the start and for the last minute; in between only
                // the buddy and the time stay, out of the video's way.
                var said = graceTicks <= HEADS_UP_TICKS || view.graceSec <= 60;
                return {
                    tone: view.graceSec <= 10 ? 'last' : 'wind', mood: 'sleepy', frac: view.graceSec / graceTotal,
                    caption: said ? t('capGrace') : '', big: countdown(view.graceSec), pop: view.graceSec <= 10
                };
            }
            graceTicks = 0;
            graceTotal = 0;
            if (view.mode !== 'ok') return null;
            var left = view.remainingSec;
            // More time was given, or nothing limits it any more.
            if (left === null || left > 300) headsUp = 0;
            // Whatever comes first is counted down.
            var toBreak = view.breakInSec;
            if (toBreak !== null && toBreak <= 60 && (left === null || toBreak < left)) {
                return { tone: 'rest', mood: 'happy', frac: toBreak / 60, caption: t('capBreak'), big: countdown(toBreak), pop: toBreak <= 10 };
            }
            if (left !== null && left <= 60) {
                return { tone: left <= 10 ? 'last' : 'soon', mood: 'hurry', frac: left / 60, caption: t('capLast'), big: countdown(left), pop: left <= 10 };
            }
            // Only counted while it shows: a break counting down, or the break
            // itself, puts it off and does not use it up.
            if (headsUp > 0) {
                headsUp--;
                return { tone: 'calm', mood: 'happy', frac: left / 300, caption: t('capSoon'), big: t('bigSoon', { n: minutesUp(left) }), pop: false };
            }
            return null;
        }

        // ---- screens ------------------------------------------------------------

        // One PIN for a parent to remember: when Math Tube already has one, it
        // is asked for instead of letting whoever sits there choose another.
        function syncPin() {
            if (!model.hasPin()) model.adoptPin(ST.shell.pinOf(win, MATH_TUBE, MATH_TUBE_STORAGE), now());
        }

        function settingsScreen() {
            function minutes(n) { return t('min', { n: n }); }

            push(menu({
                title: function () { return t('settingsTitle'); },
                sub: function () {
                    var limit = model.dailyLimitMinutes();
                    var used = model.usedMinutes();
                    return (limit ? t('todayOf', { used: used, limit: limit }) : t('today', { used: used })) + ' · v' + ST.VERSION;
                },
                hint: t('settingsHint'),
                back: pop,
                items: function () {
                    var c = model.config();
                    var list = [
                        option('optDaily', 'daily', core.DAILY, minutes),
                        { label: t('optSession'), value: sessionValue(), run: sessionScreen },
                        option('optGrace', 'grace', core.GRACE, function (n) { return t('upTo', { n: n }); }),
                        option('optBreakEvery', 'breakEvery', core.BREAK_EVERY, minutes),
                        option('optBreakLen', 'breakLen', core.BREAK_LEN, minutes)
                    ];
                    // A session does not look at today's limit, so adding to it
                    // would change nothing on screen.
                    if (c.daily && !model.hasSession()) {
                        list.push({ label: t('addToday'), run: function () { model.addToday(15, now()); commit(); ui.toast(t('added')); } });
                    }
                    list.push({ label: t('changePin'), run: function () { shell.choosePin(function () { }); } });
                    return list;
                }
            }));
        }

        function sessionValue() {
            if (!model.hasSession()) return t('off');
            if (view.unlimited) return t('noLimit');
            return view.sessionRemainingSec > 0 ? t('minLeft', { n: minutesUp(view.sessionRemainingSec) }) : t('sessionOver');
        }

        // Asks once more before a session goes past what is left of today.
        function confirmPastDaily(minutes, adding, then) {
            var left = model.pastDaily(minutes, adding);
            if (left === null) return then();
            push(menu({
                title: function () { return t('pastTitle'); },
                sub: function () { return t('pastSub', { n: left }); },
                back: pop,
                items: function () {
                    return [
                        { label: t('pastNo'), run: pop },
                        { label: t('pastYes'), run: function () { pop(); then(); } }
                    ];
                }
            }));
        }

        function sessionScreen() {
            push(menu({
                title: function () { return t('chooseTitle'); },
                sub: function () { return t('chooseSub'); },
                back: pop,
                items: function () {
                    function begin(n, label) {
                        return {
                            label: label,
                            run: function () {
                                confirmPastDaily(n, false, function () {
                                    model.startSession(n, now());
                                    shell.clear();
                                    commit();
                                    ui.toast(t('sessionStarted', { length: label }));
                                });
                            }
                        };
                    }
                    var list = [];
                    for (var i = 0; i < core.SESSION.length; i++) list.push(begin(core.SESSION[i], t('minutes', { n: core.SESSION[i] })));
                    list.push(begin(0, t('unlimited')));
                    if (model.hasSession()) {
                        list.push({ label: t('endSession'), run: function () { model.endSession(now()); shell.clear(); commit(); ui.toast(t('sessionEnded')); } });
                    }
                    return list;
                }
            }));
        }

        var settingsRow = function () { return { label: t('settings'), value: t('parentPin'), run: shell.openSettings }; };
        var exitRow = function () { return { label: t('exit'), run: function () { save(); yt.exitApp(win); } }; };

        function baseScreen(mode) {
            var def;
            if (mode === 'locked') {
                var more = function (n) {
                    return {
                        label: t('addMinutes', { n: n }),
                        value: t('parentPin'),
                        run: function () {
                            askPin(function () {
                                confirmPastDaily(n, true, function () { model.extend(n, now()); commit(); });
                            });
                        }
                    };
                };
                def = {
                    hero: function () { return { tone: 'night', mood: 'sleep', frac: 0 }; },
                    title: function () { return t('lockedTitle'); },
                    sub: function () {
                        return view.reason === 'daily' ? t('lockedDaily', { used: model.usedMinutes(), limit: model.dailyLimitMinutes() }) : t('lockedSession');
                    },
                    items: function () {
                        var session = { label: t('newSession'), value: t('parentPin'), run: function () { askPin(sessionScreen); } };
                        return [more(5), more(15), session, settingsRow(), exitRow()];
                    }
                };
            } else {
                def = {
                    hero: function () {
                        return { tone: 'rest', mood: 'rest', frac: view.breakRemainingSec / (model.config().breakLen * 60), big: clock(view.breakRemainingSec) };
                    },
                    title: function () { return t('breakTitle'); },
                    sub: function () { return t('breakSub'); },
                    items: function () {
                        return [
                            { label: t('skipBreak'), value: t('parentPin'), run: function () { askPin(function () { model.skipBreak(now()); commit(); }); } },
                            exitRow()
                        ];
                    }
                };
            }
            var screen = menu(def);
            screen.mode = mode;
            return screen;
        }

        // ---- the loop -------------------------------------------------------------

        function step() {
            view = model.tick(now(), { visible: doc.visibilityState !== 'hidden', video: yt.videoInfo(win) });
            var wasBlocking = blocking;
            blocking = view.mode === 'locked' || view.mode === 'break';
            if (!blocking) shell.setBase(null);
            else if (!shell.base() || shell.base().mode !== view.mode) shell.setBase(baseScreen(view.mode));
            if (blocking) {
                blockedBy = view.mode;
                enforce();
            } else if (wasBlocking && pausedByUs) {
                pausedByUs = false;
                // The video goes on when someone asked for it (PIN, a session
                // choice) or when an eye break is over. A lock that lifts by
                // itself, like at midnight, leaves it paused: nobody may be there.
                if (shell.isActing() || blockedBy === 'break') yt.resume(doc);
            }

            if (model.takeEvent() || ++ticks % SAVE_EVERY_TICKS === 0) save();
            shell.refresh();

            // Last, so that nothing about the card can hold up the limits. The
            // last minute needs no warning of its own: the card counts it down.
            if (view.warn === '5') headsUp = HEADS_UP_TICKS;
            ui.timer(counterCard());
        }

        // YouTube starts the next video on its own; keep it stopped while a
        // limit screen is up.
        function enforce() {
            if (blocking && yt.pauseAll(doc)) pausedByUs = true;
        }

        shell.listen();

        // ---- start --------------------------------------------------------------------

        shell.settingsEntry('screentime', function () { return { title: 'Screen Time', summary: t('entrySummary') }; });

        win.__ytmodScreenTime = {
            version: ST.VERSION,
            takeDirty: shell.takeDirty,
            openSettings: shell.openNow,
            view: function () { return view; }
        };

        save();
        guarded(step)();
        win.setInterval(guarded(step), Math.max(16, Math.round(1000 / shell.scale)));
        win.setInterval(guarded(enforce), 500);
        win.setTimeout(guarded(function () {
            if (model.hasPin() || model.hints() >= 3) return;
            model.hintShown(now());
            save();
            ui.toast(t('hintSetup'), 9000);
        }), 3000);
    }

    ST.main = { start: start };
    if (typeof window !== 'undefined' && window.document) start(window);
})(typeof __ST !== 'undefined' ? __ST : module.exports);
