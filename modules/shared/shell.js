/* The part of a built-in module's controller that does not depend on its rules:
 * the clock, saving the state, the stack of screens (menus and the PIN pad)
 * and the key handling. Each module has its own copy, in its own script.
 *
 * Runs on its own (state in localStorage). Under YT Mod the service also sets
 * a host object, { api: 1, seed, launchId }, before the module's code and calls
 * the module's takeDirty() every few seconds, so the state also survives
 * YouTube's "Reset app". A host that can be called (window mode) also has
 * onSave(), so that it need not wait for its next look.
 */
(function (ST) {
    'use strict';

    var YELLOW = 405;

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

    function cycle(list, value, dir) {
        var i = list.indexOf(value);
        return list[(i + dir + list.length) % list.length];
    }

    // Where the built-in modules save their states, and so their copies of the
    // parent PIN. In this order: the PIN of a Screen Time too old to say when it
    // was set is the one Math Tube got from it, or a newer one.
    var PIN_STORES = ['ytmod.screentime.v1', 'ytmod.mathtube.v1'];

    // Two presses of a key with no release between them are one long press, if
    // they are no further apart than this: a remote repeats after about half a
    // second. Later than that, the release got lost.
    var REPEAT_MS = 700;

    // o: { name: the module's, host: what the service left for this module,
    //      storageKey, strings, ui: see ui.create,
    //      needsPin: whether its settings are for a parent only; without a
    //      parent PIN the module is then off, see ready(),
    //      step(): one turn of the module's loop,
    //      settingsScreen(): pushes the module's settings }
    // The module's model goes in with use(), before anything else happens.
    function create(win, o) {
        var doc = win.document;
        var host = o.host || {};
        var ui = ST.ui.create(doc, o.ui);
        var model = null;
        var stack = [];         // screens a person opened: PIN pad, settings, ...
        var base = null;        // the screen a limit demands
        var acting = false;     // true while a step runs because a person chose something
        var held = {};          // keys whose keydown we swallowed
        var downAt = {};        // when each key that is down was last reported
        var dirty = null;       // state JSON the service has not fetched yet
        // Read before the first save, which writes it back with the module's state.
        var pin = ST.base.readPin({}, readStored(o.storageKey) || {});
        var pinUnsaved = false;
        var pins = ST.base.pins(pin, function () { pinUnsaved = true; });

        // clockScale / clockBase exist for the tests and recordings: a session
        // of 15 minutes should not take 15 minutes to watch end.
        var scale = host.clockScale > 0 ? host.clockScale : 1;
        var realStart = Date.now();
        var clockStart = host.clockBase > 0 ? host.clockBase : realStart;
        function now() { return clockStart + (Date.now() - realStart) * scale; }

        var t = ST.i18n.create(function () {
            return ST.i18n.pickLang([host.lang, doc.documentElement && doc.documentElement.lang, win.navigator && win.navigator.language]);
        }, o.strings);

        function readStored(key) {
            try { return JSON.parse(win.localStorage.getItem(key)); } catch (e) { return null; }
        }

        // Takes over the PIN and the wrong tries of the other modules, switched
        // off or not, and of the launcher (host.pin) where theirs are newer.
        // Returns whether the PIN is another one now. Then everything a person
        // opened here is closed: it was opened without that PIN, and a pad left
        // on "choose a PIN" must not replace it.
        function syncPin() {
            var all = PIN_STORES.map(function (key) { return key === o.storageKey ? pin : readStored(key); });
            var changed = pins.sync(all.concat([host.seed, host.pin]));
            if (changed) stack = [];
            return changed;
        }

        // Whether the module may do its work.
        function ready() { return !o.needsPin || pins.has(); }

        function save() {
            var json, k;
            var all = {};
            var s = model.state();
            for (k in s) all[k] = s[k];
            for (k in pin) all[k] = pin[k];
            try { json = JSON.stringify(all); } catch (e) { return; }
            pinUnsaved = false;
            dirty = json;
            try { win.localStorage.setItem(o.storageKey, json); } catch (e2) { /* storage full or blocked */ }
            if (host.onSave) try { host.onSave(); } catch (e3) { /* it still looks by itself */ }
        }

        // Has the service fetch the state now instead of within seconds, so that
        // leaving YouTube right after a wrong PIN does not hide it from the
        // launcher. It listens for this line (service/lib/injector.js); taken from
        // the console before the page can replace it.
        var consoleDebug = win.console && win.console.debug;
        function saveNow() {
            save();
            try { consoleDebug.call(win.console, 'ytmod:sync'); } catch (e) { /* fetched a little later */ }
        }

        // One turn of the module's loop.
        function step() {
            syncPin();
            o.step();
            if (pinUnsaved) save();
        }

        function commit() {
            save();
            acting = true;
            try { step(); } finally { acting = false; }
        }

        function guarded(fn) {
            return function () {
                try { return fn.apply(this, arguments); } catch (e) {
                    try { win.console.error('[' + o.name + '] ' + (e && e.stack || e)); } catch (e2) { /* no console */ }
                }
            };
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

        // A settings row that steps through `list`; 0 reads as "Off".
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

        // done(value) returns a message to stay on the pad, or nothing once it
        // has moved on itself.
        function pinPad(title, done) {
            var p = { value: '', focus: 0, message: '' };
            function press(ch) {
                if (ch === '✕') return pop();
                if (ch === '⌫') { p.value = p.value.slice(0, -1); return; }
                p.value += ch;
                if (p.value.length < 4) return;
                var value = p.value;
                p.value = '';
                var message = done(value);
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
            push(pinPad(t('pinTitle'), function (value) {
                syncPin();
                var r = pins.check(value, now());
                // Saved at once: neither reloading the page nor another module's
                // pad is a way to more tries.
                saveNow();
                if (!r.ok) {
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
                    if (syncPin()) return;
                    pop();
                    if (second !== first) {
                        choosePin(then);
                        top().message = t('pinMismatch');
                        return;
                    }
                    pins.set(first, now());
                    commit();
                    saveNow();
                    ui.toast(t('pinSaved'));
                    then();
                }));
            }));
        }

        // then() once a parent has entered the PIN, or chosen it when there is none.
        function unlock(then) {
            syncPin();
            if (pins.has()) askPin(then); else choosePin(then);
        }

        function openSettings() {
            if (stack.length) return;
            if (o.needsPin) unlock(o.settingsScreen); else o.settingsScreen();
        }

        // The modules on this page that have settings, in the order they were
        // injected: [{ name, needsPin, open() }]. Shared by all of them. open()
        // shows the settings at once: the list has asked for the PIN.
        var withSettings = win.__ytmodSettings = win.__ytmodSettings || [];

        function changePin() {
            unlock(function () { choosePin(function () { }); });
        }

        // The YELLOW button: a list of the modules to set up, and the parent PIN.
        // The module injected first gets the key, so the list is its own. While its
        // limit has the screen it takes every key, and another module's settings
        // could be seen but not used: then it opens its own.
        function openFromButton() {
            if (stack.length) return;
            if (base) return openSettings();
            push(menu({
                title: function () { return t('settingsOf'); },
                back: pop,
                items: function () {
                    var rows = withSettings.map(function (m) {
                        function open() { stack = []; m.open(); }
                        return { label: m.name, value: m.needsPin ? t('parentPin') : '', run: function () { if (m.needsPin) unlock(open); else open(); } };
                    });
                    rows.push({
                        label: t('pinTitle'),
                        value: t(pins.has() ? 'changePin' : 'pinNone'),
                        run: pins.has() ? changePin : function () { choosePin(function () { }); }
                    });
                    return rows;
                }
            }));
        }

        // ---- keys -------------------------------------------------------------------

        function swallow(e) {
            e.preventDefault();
            e.stopImmediatePropagation();
        }

        // Also for keys that are not ours yet: one held since before a screen came
        // up does not press anything on it. Not all TVs say e.repeat.
        function isRepeat(e) {
            var last = downAt[e.keyCode];
            if (e.type === 'keyup') delete downAt[e.keyCode];
            if (e.type !== 'keydown') return false;
            downAt[e.keyCode] = Date.now();
            return !!e.repeat || (last !== undefined && downAt[e.keyCode] - last < REPEAT_MS);
        }

        var onKey = guarded(function (e) {
            var code = e.keyCode;
            var active = !!top();
            var repeat = isRepeat(e);
            if (e.type === 'keydown') {
                if (!active && code !== YELLOW) return;
                held[code] = true;
                swallow(e);
                var k = ST.ui.intent(code);
                // Holding an arrow moves on; holding OK is one press.
                if (!k || (repeat && k === 'ok')) return;
                if (k === 'yellow') openFromButton();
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
        // listeners (the built-in modules are injected first), so nothing sees
        // a key we take.
        function listen() {
            withSettings.push({ name: o.name, needsPin: !!o.needsPin, open: openUnlocked });
            win.addEventListener('keydown', onKey, true);
            win.addEventListener('keyup', onKey, true);
            win.addEventListener('keypress', onKey, true);
        }

        // Opened from outside our own key handling, so drawn at once, in place
        // of what was open here: the list can be another module's, over our screens.
        function fromOutside(open) {
            return guarded(function () {
                stack = [];
                open();
                refresh();
            });
        }
        var openNow = fromOutside(openSettings);
        // The PIN may have been chosen in the list a moment ago.
        var openUnlocked = fromOutside(function () { syncPin(); o.settingsScreen(); });

        // The entry in YouTube's own settings page; labels() -> { title, summary }.
        function settingsEntry(id, labels) {
            var entry = ST.yt.installSettingsEntry(win, {
                id: id,
                labels: labels,
                onOpen: openNow
            });
            var runs = 0;
            var timer = win.setInterval(guarded(function () {
                entry.patch();
                if (++runs >= 200) win.clearInterval(timer);
            }), 1500);
        }

        return {
            ui: ui,
            t: t,
            now: now,
            scale: scale,
            realStart: realStart,
            readLocal: function () { return readStored(o.storageKey); },
            use: function (m) { model = m; },
            save: save,
            commit: commit,
            step: guarded(step),
            isActing: function () { return acting; },
            guarded: guarded,
            push: push,
            pop: pop,
            // Closes everything a person opened; a limit's screen stays.
            clear: function () { stack = []; },
            // Whether a person has one of them open.
            isOpen: function () { return stack.length > 0; },
            base: function () { return base; },
            setBase: function (screen) { base = screen; },
            refresh: refresh,
            menu: menu,
            option: option,
            askPin: askPin,
            ready: ready,
            openSettings: openSettings,
            openNow: openNow,
            listen: listen,
            settingsEntry: settingsEntry,
            // The state as JSON if it changed since the last call, else null.
            takeDirty: function () { var d = dirty; dirty = null; return d; }
        };
    }

    ST.shell = { create: create, minutesUp: minutesUp, clock: clock, countdown: countdown };
})(typeof __ST !== 'undefined' ? __ST : module.exports);
