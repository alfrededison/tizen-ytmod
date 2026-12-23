/* Screen Time controller: loads the state, ticks the core once a second and
 * turns its answer into screens and key handling.
 *
 * Runs on its own (state in localStorage). Under YT Mod the service also sets
 * window.__ytmodHost = { api: 1, seed, launchId } before this code and reads
 * window.__ytmodScreenTime.takeDirty() every few seconds, so the state also
 * survives YouTube's "Reset app".
 */
(function (ST) {
    'use strict';

    var STORAGE_KEY = 'ytmod.screentime.v1';
    var LAUNCH_KEY = 'ytmod.screentime.launch';
    var SAVE_EVERY_TICKS = 30;
    // How long "5 minutes" and the reason for the grace stay up. Counted in ticks
    // (seconds), not by the clock, which someone may set back meanwhile.
    var HEADS_UP_TICKS = 8;
    var YELLOW = 405;

    function start(win) {
        if (win.__ytmodScreenTime) return;
        var doc = win.document;
        var host = win.__ytmodHost || {};
        var core = ST.core;
        var yt = ST.yt;

        // clockScale / clockBase exist for the tests and recordings: a session
        // of 15 minutes should not take 15 minutes to watch end.
        var scale = host.clockScale > 0 ? host.clockScale : 1;
        var realStart = Date.now();
        var clockStart = host.clockBase > 0 ? host.clockBase : realStart;
        function now() { return clockStart + (Date.now() - realStart) * scale; }

        function readLocal() {
            try { return JSON.parse(win.localStorage.getItem(STORAGE_KEY)); } catch (e) { return null; }
        }

        // One id per start of the app; a reload inside the app keeps it, so a
        // session without a limit lasts until the app is closed.
        function launchId() {
            if (host.launchId) return String(host.launchId);
            try {
                var id = win.sessionStorage.getItem(LAUNCH_KEY);
                if (!id) {
                    id = realStart + '-' + Math.floor(Math.random() * 1e9);
                    win.sessionStorage.setItem(LAUNCH_KEY, id);
                }
                return id;
            } catch (e) { return 'page-' + realStart; }
        }

        var model = core.create({ state: core.pickNewer(readLocal(), host.seed), launchId: launchId() });
        var ui = ST.ui.create(doc);
        var t = ST.i18n.create(function () {
            return ST.i18n.pickLang([host.lang, doc.documentElement && doc.documentElement.lang, win.navigator && win.navigator.language]);
        });

        var view = { mode: 'off' };
        var stack = [];         // screens a person opened: PIN pad, session length, settings
        var base = null;        // the screen a limit demands: locked, break
        var blocking = false;
        var blockedBy = null;   // the mode of the limit screen that is, or just was, up
        var acting = false;     // true while a step runs because a person chose something
        var pausedByUs = false;
        var held = {};          // keys whose keydown we swallowed
        var ticks = 0;
        var dirty = null;       // state JSON the service has not fetched yet
        var headsUp = 0;        // ticks "5 minutes" still has to be on screen
        var graceTicks = 0;     // ticks since the grace began, 0 outside one
        var graceTotal = 0;     // the longest the grace has been, for the rim

        function save() {
            var json;
            try { json = JSON.stringify(model.state()); } catch (e) { return; }
            dirty = json;
            try { win.localStorage.setItem(STORAGE_KEY, json); } catch (e2) { /* storage full or blocked */ }
        }

        function minutesUp(sec) { return Math.max(1, Math.ceil(sec / 60)); }

        function clock(sec) {
            sec = Math.max(0, Math.round(sec));
            var s = sec % 60;
            return Math.floor(sec / 60) + ':' + (s < 10 ? '0' : '') + s;
        }

        // Counting down: the last ten seconds are plain numbers a child can
        // count along with.
        function countdown(sec) {
            sec = Math.max(0, Math.ceil(sec));
            return sec <= 10 ? String(sec) : clock(sec);
        }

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

        function top() { return stack.length ? stack[stack.length - 1] : base; }
        function push(screen) { stack.push(screen); }
        function pop() { stack.pop(); }

        function refresh() {
            var screen = top();
            ui.show(screen ? screen.describe() : null);
        }

        // def: { title(), sub(), items() -> [{ label, value, run(), change(dir) }], hint, back(),
        //        hero() -> the buddy heading the screen, see ui.show }
        function menu(def) {
            var m = { focus: 0 };
            m.describe = function () {
                var items = def.items();
                if (m.focus > items.length - 1) m.focus = items.length - 1;
                var rows = [];
                for (var i = 0; i < items.length; i++) rows.push({ label: items[i].label, value: items[i].value || '' });
                return {
                    type: 'menu', title: def.title(), sub: def.sub ? def.sub() : '', items: rows, focus: m.focus,
                    hint: def.hint || t('menuHint'), hero: def.hero ? def.hero() : null
                };
            };
            m.key = function (k) {
                var items = def.items();
                var it = items[m.focus];
                if (k === 'up') m.focus = Math.max(0, m.focus - 1);
                else if (k === 'down') m.focus = Math.min(items.length - 1, m.focus + 1);
                else if (k === 'back') { if (def.back) def.back(); }
                else if (it && it.change && (k === 'ok' || k === 'left' || k === 'right')) it.change(k === 'left' ? -1 : 1);
                else if (it && it.run && k === 'ok') it.run();
            };
            return m;
        }

        // done(pin) returns a message to stay on the pad, or nothing once it
        // has moved on itself.
        function pinPad(title, done) {
            var p = { value: '', focus: 0, message: '' };
            function press(ch) {
                if (ch === '✕') return pop();
                if (ch === '⌫') { p.value = p.value.slice(0, -1); return; }
                p.value += ch;
                if (p.value.length < 4) return;
                var pin = p.value;
                p.value = '';
                var message = done(pin);
                if (message) p.message = message;
            }
            p.describe = function () {
                return { type: 'pin', title: title, message: p.message, count: p.value.length, focus: p.focus, hint: t('pinHint') };
            };
            p.key = function (k) {
                if (k === 'up') { if (p.focus >= 3) p.focus -= 3; }
                else if (k === 'down') { if (p.focus < 9) p.focus += 3; }
                else if (k === 'left') { if (p.focus % 3 > 0) p.focus -= 1; }
                else if (k === 'right') { if (p.focus % 3 < 2) p.focus += 1; }
                else if (k === 'ok') press(ST.ui.PIN_KEYS[p.focus]);
                else if (k === 'del') press('⌫');
                else if (k === 'back') pop();
                else if (/^d\d$/.test(k)) press(k.charAt(1));
            };
            return p;
        }

        function askPin(then) {
            push(pinPad(t('pinTitle'), function (pin) {
                var r = model.checkPin(pin, now());
                if (!r.ok) {
                    // Saved at once: reloading the page is not a way to more tries.
                    save();
                    return r.lockedSec ? t('pinLocked', { n: r.lockedSec }) : t('pinWrong', { n: r.triesLeft });
                }
                pop();
                then();
            }));
        }

        function choosePin(then) {
            push(pinPad(t('pinNew'), function (first) {
                pop();
                push(pinPad(t('pinRepeat'), function (second) {
                    pop();
                    if (second !== first) {
                        choosePin(then);
                        top().message = t('pinMismatch');
                        return;
                    }
                    model.setPin(first, now());
                    commit();
                    ui.toast(t('pinSaved'));
                    then();
                }));
            }));
        }

        function commit() {
            save();
            acting = true;
            try { step(); } finally { acting = false; }
        }

        function cycle(list, value, dir) {
            var i = list.indexOf(value);
            return list[(i + dir + list.length) % list.length];
        }

        function settingsScreen() {
            function option(labelKey, name, list, format) {
                var value = model.config()[name];
                return {
                    label: t(labelKey),
                    value: value ? format(value) : t('off'),
                    change: function (dir) {
                        var patch = {};
                        patch[name] = cycle(list, value, dir);
                        model.setConfig(patch, now());
                        commit();
                    }
                };
            }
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
                    list.push({ label: t('changePin'), run: function () { choosePin(function () { }); } });
                    return list;
                }
            }));
        }

        // The YELLOW button, YouTube's Settings entry and the "Settings…" rows.
        function openSettings() {
            if (stack.length) return;
            if (model.hasPin()) askPin(settingsScreen); else choosePin(settingsScreen);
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
                                    stack = [];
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
                        list.push({ label: t('endSession'), run: function () { model.endSession(now()); stack = []; commit(); ui.toast(t('sessionEnded')); } });
                    }
                    return list;
                }
            }));
        }

        var settingsRow = function () { return { label: t('settings'), value: t('parentPin'), run: openSettings }; };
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
            if (!blocking) base = null;
            else if (!base || base.mode !== view.mode) base = baseScreen(view.mode);
            if (blocking) {
                blockedBy = view.mode;
                enforce();
            } else if (wasBlocking && pausedByUs) {
                pausedByUs = false;
                // The video goes on when someone asked for it (PIN, a session
                // choice) or when an eye break is over. A lock that lifts by
                // itself, like at midnight, leaves it paused: nobody may be there.
                if (acting || blockedBy === 'break') yt.resume(doc);
            }

            if (model.takeEvent() || ++ticks % SAVE_EVERY_TICKS === 0) save();
            refresh();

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

        function guarded(fn) {
            return function () {
                try { return fn.apply(this, arguments); } catch (e) {
                    try { win.console.error('[Screen Time] ' + (e && e.stack || e)); } catch (e2) { /* no console */ }
                }
            };
        }

        // ---- keys -------------------------------------------------------------------

        function swallow(e) {
            e.preventDefault();
            e.stopImmediatePropagation();
        }

        var onKey = guarded(function (e) {
            var code = e.keyCode;
            var active = !!top();
            if (e.type === 'keydown') {
                if (!active && code !== YELLOW) return;
                held[code] = true;
                swallow(e);
                var k = ST.ui.intent(code);
                if (!k) return;
                if (k === 'yellow') openSettings();
                else top().key(k);
                refresh();
                return;
            }
            if (e.type === 'keyup') {
                // Only the releases of keys we took: YouTube must still see
                // the release of a key it saw go down, or it reads a long press.
                if (!held[code]) return;
                delete held[code];
                swallow(e);
                return;
            }
            if (active) swallow(e);
        });

        // Capture on window, registered before YouTube's and TizenTube's own
        // listeners (this module is injected first), so nothing sees a key we take.
        win.addEventListener('keydown', onKey, true);
        win.addEventListener('keyup', onKey, true);
        win.addEventListener('keypress', onKey, true);

        // ---- start --------------------------------------------------------------------

        var entry = yt.installSettingsEntry(win, {
            labels: function () { return { title: 'Screen Time', summary: t('entrySummary') }; },
            onOpen: guarded(function () { openSettings(); refresh(); })
        });
        var patchRuns = 0;
        var patchTimer = win.setInterval(guarded(function () {
            entry.patch();
            if (++patchRuns >= 200) win.clearInterval(patchTimer);
        }), 1500);

        win.__ytmodScreenTime = {
            version: ST.VERSION,
            // The state as JSON if it changed since the last call, else null.
            takeDirty: function () { var d = dirty; dirty = null; return d; },
            openSettings: guarded(function () { openSettings(); refresh(); }),
            view: function () { return view; }
        };

        save();
        guarded(step)();
        win.setInterval(guarded(step), Math.max(16, Math.round(1000 / scale)));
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
