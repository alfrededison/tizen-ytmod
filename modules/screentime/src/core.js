/* Screen Time core: the rules, with no DOM and an injected clock.
 *
 * One state object (see defaults()) holds the parent's configuration, the PIN
 * hash, today's usage, the current session and the eye-break timer. tick() is
 * called about once a second with what the page looks like and answers with
 * the mode the UI must show:
 *
 *   off     no PIN yet: nothing is limited
 *   ok      watching; remainingSec is null when nothing limits it, and
 *           breakInSec is null when no eye break is coming
 *   grace   time is up but the current video may finish
 *   locked  time is up (reason: 'session' | 'daily')
 *   break   eye break until breakRemainingSec runs out
 *
 * A session is a stretch of viewing a parent starts at any time. While there
 * is one, only its own length counts: the daily limit and the eye breaks are
 * put on hold and it uses up none of today's time. The grace for the current
 * video still applies at its end. A used-up session stays, and keeps the
 * screen locked across restarts, until a parent acts or a new day begins.
 *
 * Plain ES5: this file is concatenated into the injected module and is also
 * required as-is by the Node tests.
 */
(function (ST) {
    'use strict';

    // In the built module base.js comes first; the Node tests require this file alone.
    var base = ST.base || require('../../shared/base.js').base;
    var num = base.num;
    var oneOf = base.oneOf;

    var DAILY = [0, 30, 45, 60, 90, 120, 180];
    var GRACE = [0, 3, 5, 10];
    var BREAK_EVERY = [0, 20, 30, 45];
    var BREAK_LEN = [5, 10];
    var SESSION = [15, 30, 45, 60];

    // A longer gap between two ticks is the TV sleeping or the page hanging,
    // not viewing time.
    var MAX_GAP_MS = 15000;

    // ---- state ------------------------------------------------------------------

    function dayKey(ms) {
        var d = new Date(ms);
        var m = d.getMonth() + 1;
        var day = d.getDate();
        return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
    }

    function defaults() {
        return {
            v: 1,
            savedAt: 0,
            config: { daily: 0, grace: 5, breakEvery: 0, breakLen: 5 },
            pin: null,          // { scheme: 1, salt, hash }
            day: '',            // local date the usage below belongs to
            seenAt: 0,          // the clock at the last tick, to notice it being set back
            usedSec: 0,
            extraSec: 0,        // time a parent added to today's limit
            session: null,      // { launchId, limitSec, usedSec, unlimited, startedAt }
            sinceBreakSec: 0,
            lastActiveAt: 0,
            breakUntil: 0,
            pinFails: 0,        // wrong PINs in a row; kept so a restart is not five new tries
            pinLockedUntil: 0,
            hints: 0            // how often the "press YELLOW" hint was shown
        };
    }

    function sanitize(x) {
        var s = defaults();
        if (!x || typeof x !== 'object') return s;
        var c = x.config || {};
        s.config.daily = oneOf(DAILY, c.daily, s.config.daily);
        s.config.grace = oneOf(GRACE, c.grace, s.config.grace);
        s.config.breakEvery = oneOf(BREAK_EVERY, c.breakEvery, s.config.breakEvery);
        s.config.breakLen = oneOf(BREAK_LEN, c.breakLen, s.config.breakLen);
        base.readPin(s, x);
        s.savedAt = num(x.savedAt);
        s.day = /^\d{4}-\d{2}-\d{2}$/.test(x.day) ? x.day : '';
        s.seenAt = num(x.seenAt);
        s.usedSec = num(x.usedSec);
        s.extraSec = num(x.extraSec);
        s.sinceBreakSec = num(x.sinceBreakSec);
        s.lastActiveAt = num(x.lastActiveAt);
        s.breakUntil = num(x.breakUntil);
        s.hints = num(x.hints);
        var se = x.session;
        // Up to 0.1.0 (config.askSession) a session was the answer to a question
        // at every start; what is left of one must not lock anything now.
        if (c.askSession === undefined && se && typeof se === 'object' && typeof se.launchId === 'string') {
            s.session = {
                launchId: se.launchId,
                limitSec: num(se.limitSec),
                usedSec: num(se.usedSec),
                unlimited: se.unlimited === true,
                startedAt: num(se.startedAt)
            };
        }
        return s;
    }

    function pickNewer(a, b) { return sanitize(base.newer(a, b)); }

    function create(opts) {
        opts = opts || {};
        var s = sanitize(opts.state);
        var launchId = String(opts.launchId || '');
        var rt = {
            lastTick: 0,
            prevRemaining: null,
            grace: null,        // { videoId, until }
            graceDone: false,
            breakWarned: false,
            event: false
        };

        // "No limit this time" ends with the app; a timed session goes on.
        if (s.session && s.session.unlimited && s.session.launchId !== launchId) s.session = null;

        function touch(now) {
            s.savedAt = now;
            rt.event = true;
        }

        // A new date starts a new day's usage, unless we got there by the
        // clock being set back: then today's usage simply moves to that date,
        // so changing the TV's clock backwards wins nothing. (A clock set
        // forward looks exactly like the TV having been off overnight and
        // cannot be told apart.)
        function rollDay(now) {
            var setBack = s.seenAt > 0 && now < s.seenAt;
            s.seenAt = now;
            var key = dayKey(now);
            if (s.day === key) return;
            s.day = key;
            if (!setBack) {
                s.usedSec = 0;
                s.extraSec = 0;
                // Only a session being watched right now goes on past midnight.
                var left = sessionRemaining();
                if (s.session && ((left !== null && left <= 0) || now - s.lastActiveAt > MAX_GAP_MS)) s.session = null;
            }
            touch(now);
        }

        function markActive(now) {
            // Away for a whole break length: that was the break.
            if (s.lastActiveAt && now - s.lastActiveAt >= s.config.breakLen * 60000) s.sinceBreakSec = 0;
            s.lastActiveAt = now;
        }

        function dailyRemaining() {
            return s.config.daily > 0 ? s.config.daily * 60 + s.extraSec - s.usedSec : null;
        }

        function sessionRemaining() {
            return s.session && !s.session.unlimited ? s.session.limitSec - s.session.usedSec : null;
        }

        function remaining() {
            return s.session ? sessionRemaining() : dailyRemaining();
        }

        function baseView() {
            return {
                mode: 'off', reason: null, warn: null,
                remainingSec: null, dailyRemainingSec: null, sessionRemainingSec: null,
                breakRemainingSec: 0, breakInSec: null, graceSec: 0, unlimited: false
            };
        }

        // env: { visible: boolean, video: { id, playing, ended, leftSec } | null }
        function tick(now, env) {
            env = env || {};
            var view = baseView();
            var gap = rt.lastTick ? Math.max(0, Math.min(now - rt.lastTick, MAX_GAP_MS)) / 1000 : 0;
            rt.lastTick = now;
            rollDay(now);
            if (!s.pin) return view;

            if (s.breakUntil) {
                // Never longer than one break, whatever the clock did meanwhile.
                if (s.breakUntil > now + s.config.breakLen * 60000) s.breakUntil = now + s.config.breakLen * 60000;
                if (now < s.breakUntil) {
                    view.mode = 'break';
                    view.breakRemainingSec = Math.ceil((s.breakUntil - now) / 1000);
                    rt.prevRemaining = null;
                    return view;
                }
                s.breakUntil = 0;
                s.sinceBreakSec = 0;
                touch(now);
            }

            if (s.session && s.session.unlimited) {
                if (gap > 0 && env.visible !== false) { markActive(now); s.savedAt = now; }
                view.mode = 'ok';
                view.unlimited = true;
                rt.prevRemaining = null;
                return view;
            }

            var before = remaining();
            if (gap > 0 && env.visible !== false && (before === null || before > 0 || rt.grace)) {
                markActive(now);
                if (s.session) {
                    s.session.usedSec += gap;
                } else {
                    s.usedSec += gap;
                    s.sinceBreakSec += gap;
                }
                s.savedAt = now;
            }

            var rem = remaining();
            view.dailyRemainingSec = dailyRemaining();
            view.sessionRemainingSec = sessionRemaining();

            if (rem !== null && rem <= 0) {
                view.remainingSec = 0;
                rt.prevRemaining = null;
                var v = env.video;
                if (!rt.grace && !rt.graceDone && s.config.grace > 0 && v && v.playing) {
                    rt.grace = { videoId: v.id, until: now + s.config.grace * 60000 };
                }
                if (rt.grace) {
                    var over = now >= rt.grace.until || !v || v.id !== rt.grace.videoId || v.ended || !(v.leftSec > 0);
                    if (!over) {
                        view.mode = 'grace';
                        view.graceSec = Math.ceil(Math.min((rt.grace.until - now) / 1000, v.leftSec));
                        return view;
                    }
                    rt.grace = null;
                }
                if (!rt.graceDone) touch(now);
                rt.graceDone = true;
                view.mode = 'locked';
                view.reason = s.session ? 'session' : 'daily';
                return view;
            }
            rt.grace = null;
            rt.graceDone = false;

            if (!s.session && s.config.breakEvery > 0) {
                var untilBreak = s.config.breakEvery * 60 - s.sinceBreakSec;
                if (untilBreak <= 0) {
                    s.breakUntil = now + s.config.breakLen * 60000;
                    s.sinceBreakSec = 0;
                    rt.breakWarned = false;
                    rt.prevRemaining = null;
                    touch(now);
                    view.mode = 'break';
                    view.breakRemainingSec = s.config.breakLen * 60;
                    return view;
                }
                view.breakInSec = untilBreak;
                if (untilBreak > 60) rt.breakWarned = false;
                else if (!rt.breakWarned) { rt.breakWarned = true; view.warn = 'break'; }
            }

            if (rem !== null && rt.prevRemaining !== null) {
                if (rt.prevRemaining > 60 && rem <= 60) view.warn = '1';
                else if (rt.prevRemaining > 300 && rem <= 300) view.warn = '5';
            }
            rt.prevRemaining = rem;
            view.mode = 'ok';
            view.remainingSec = rem;
            return view;
        }

        // The limits change hands: warnings and the grace start afresh.
        function switchLimits(now) {
            rt.grace = null;
            rt.graceDone = false;
            rt.prevRemaining = null;
            rt.breakWarned = false;
            touch(now);
        }

        // Replaces a running session. `minutes` 0 means no limit.
        function startSession(minutes, now) {
            if (s.breakUntil) { s.breakUntil = 0; s.sinceBreakSec = 0; }
            markActive(now);
            s.session = { launchId: launchId, limitSec: num(minutes) * 60, usedSec: 0, unlimited: !num(minutes), startedAt: now };
            switchLimits(now);
        }

        // Back to the daily limit and the eye breaks.
        function endSession(now) {
            s.session = null;
            switchLimits(now);
        }

        // From the lock screen: `minutes` more viewing right now. A session
        // gets them; without one, today's limit grows by what it is short of.
        function extend(minutes, now) {
            var add = num(minutes) * 60;
            rollDay(now);
            if (s.session) {
                s.session.limitSec = Math.max(s.session.limitSec, s.session.usedSec) + add;
            } else {
                var d = dailyRemaining();
                if (d !== null && d < add) s.extraSec += add - d;
            }
            touch(now);
        }

        // Whether a session of `minutes` (0: no limit), or the one there is with
        // `minutes` added, is longer than what is left of today: then the
        // minutes left, else null. Adding to today itself never is.
        function pastDaily(minutes, adding) {
            var left = dailyRemaining();
            if (left === null || (adding && !s.session)) return null;
            var total = minutes ? num(minutes) * 60 : Infinity;
            if (adding) total += Math.max(s.session.limitSec, s.session.usedSec);
            return total > left ? Math.max(0, Math.floor(left / 60)) : null;
        }

        // From the settings: today's limit grows by `minutes`, whatever is left.
        function addToday(minutes, now) {
            rollDay(now);
            s.extraSec += num(minutes) * 60;
            touch(now);
        }

        function skipBreak(now) {
            s.breakUntil = 0;
            s.sinceBreakSec = 0;
            touch(now);
        }

        function setConfig(patch, now) {
            var merged = {};
            var k;
            for (k in s.config) merged[k] = s.config[k];
            for (k in patch) merged[k] = patch[k];
            s.config = sanitize({ config: merged }).config;
            touch(now);
        }

        var pins = base.pins(s, touch);

        return {
            tick: tick,
            startSession: startSession,
            endSession: endSession,
            extend: extend,
            addToday: addToday,
            pastDaily: pastDaily,
            skipBreak: skipBreak,
            setConfig: setConfig,
            setPin: pins.set,
            adoptPin: pins.adopt,
            checkPin: pins.check,
            hasPin: pins.has,
            config: function () { return s.config; },
            hasSession: function () { return !!s.session; },
            usedMinutes: function () { return Math.floor(s.usedSec / 60); },
            dailyLimitMinutes: function () { return s.config.daily > 0 ? Math.round((s.config.daily * 60 + s.extraSec) / 60) : 0; },
            hintShown: function (now) { s.hints++; touch(now); return s.hints; },
            hints: function () { return s.hints; },
            // True once after anything a parent or a limit changed; plain
            // usage is saved on the caller's own schedule.
            takeEvent: function () { var e = rt.event; rt.event = false; return e; },
            state: function () { return s; }
        };
    }

    ST.core = {
        create: create,
        sanitize: sanitize,
        pickNewer: pickNewer,
        hashPin: base.hashPin,
        sha256: base.sha256,
        dayKey: dayKey,
        DAILY: DAILY,
        GRACE: GRACE,
        BREAK_EVERY: BREAK_EVERY,
        BREAK_LEN: BREAK_LEN,
        SESSION: SESSION
    };
})(typeof __ST !== 'undefined' ? __ST : module.exports);
