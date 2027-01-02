/* YT Mod launcher UI. Plain ES5 so it runs on every Tizen web engine.
 *
 * Normal launch: splash (1.5 s, or open a settings screen) -> POST /api/launch
 * -> the service checks Developer Mode and the userscript -> this app exits ->
 * the service relaunches it in debug mode and navigates it to YouTube TV.
 * Debug relaunch: this page loads again for a moment; the state says
 * "debugging"/"connecting", so it just shows "Starting YouTube…".
 * Window mode (a setting): the service answers with the scripts instead, and
 * this page stays and opens YouTube in a window of its own (ytwindow.js). If
 * that does not work on this TV, it launches the normal way.
 *
 * Two settings screens, one key each on the splash:
 *   ▲ / GREEN  where TizenTube comes from
 *   ▼ / RED    modules: Screen Time and Math Tube (on/off/version) and custom
 *              script URLs; and the parent PIN. Once it is set, this screen
 *              asks for it.
 */
(function () {
    'use strict';

    var API = 'http://127.0.0.1:8094';
    var KEY = {
        LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13, BACK: 10009, ESC: 27,
        RED: 403, GREEN: 404, G: 71, R: 82, IME_DONE: 65376, IME_CANCEL: 65385
    };
    var SPLASH_MS = 1500;
    var LOADING_WATCHDOG_MS = 30000;
    var URL_PREFIX = 'https://';
    // The same ids as in service/lib/modules.js.
    var BUILT_IN = [
        { id: 'screentime', name: 'Screen Time', intro: 'stIntro' },
        { id: 'math-tube', name: 'Math Tube', intro: 'mtIntro' }
    ];
    var LAUNCHER_KEY = 'ytmod.launcher.key';

    var screen = null;
    var splashTimer = null;
    var splashStart = 0;
    var watchdog = null;
    var pollTimer = null;
    var settingsItems = [];
    var settingsFocus = 0;
    var listBack = null;        // what BACK does on the list screen
    var listToken = 0;          // changes whenever the list screen shows something else
    var listRedraw = null;      // rebuilds the modules list on screen from the current state: listRedraw(note)
    var padToken = 0;           // changes whenever the PIN pad is for something else
    var modPin = null;          // the parent PIN, once entered for the Modules screens
    var adding = false;
    var lastState = null;
    var youtube = null;         // window mode: the running YtWindow
    var modeItem = null;        // the row that switches window mode, as last built
    var launcherKey = null;
    var T = window.T;

    function $(id) { return document.getElementById(id); }

    function esc(s) {
        return String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    // What the service answers is English; about the PIN it also says how things
    // stand, for a text in the TV's language.
    function errorText(data, status) {
        if (data.lockedSec) return T('pinLocked', { n: data.lockedSec });
        if (data.triesLeft) return T('pinWrong', { n: data.triesLeft });
        return data.error || ('HTTP ' + status);
    }

    function request(method, path, body, cb) {
        var xhr = new XMLHttpRequest();
        xhr.open(method, API + path, true);
        xhr.timeout = 25000;
        if (body) xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.onload = function () {
            var data = {};
            try { data = JSON.parse(xhr.responseText); } catch (e) { /* empty */ }
            if (xhr.status >= 200 && xhr.status < 300) cb(null, data);
            else cb(new Error(errorText(data, xhr.status)), data);
        };
        xhr.onerror = function () { cb(new Error('Service not reachable')); };
        xhr.ontimeout = function () { cb(new Error('Service timed out')); };
        xhr.send(body ? JSON.stringify(body) : null);
    }

    // ---- TV integration ----------------------------------------------------

    function registerKeys() {
        if (typeof tizen === 'undefined' || !tizen.tvinputdevice) return;
        // Registered here, before YouTube takes over the page: key registration
        // is per app and survives the navigation.
        var keys = ['ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue',
            'MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop',
            'MediaFastForward', 'MediaRewind', 'MediaTrackNext', 'MediaTrackPrevious',
            // For the PIN pads, here and in Screen Time: the TV keeps number
            // keys (remote or SmartThings) from an app that has not registered them.
            '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
        for (var i = 0; i < keys.length; i++) {
            try { tizen.tvinputdevice.registerKey(keys[i]); } catch (e) { /* not on this model */ }
        }
    }

    function keepScreenOn() {
        try {
            webapis.appcommon.setScreenSaver(webapis.appcommon.AppCommonScreenSaverState.SCREEN_SAVER_OFF);
        } catch (e) { /* no webapis */ }
    }

    function startService() {
        if (typeof tizen === 'undefined') return;
        try {
            var pkgId = tizen.application.getCurrentApplication().appInfo.packageId;
            tizen.application.launchAppControl(
                new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/service'),
                pkgId + '.YtModService',
                function () { },
                function () { }
            );
        } catch (e) { /* desktop */ }
    }

    function exitApp() {
        try { tizen.application.getCurrentApplication().exit(); } catch (e) { window.close(); }
    }

    // The texts that are not redrawn with their screen.
    function applyText() {
        $('splashHint').innerHTML = T('splashHint');
        $('statusHint').innerHTML = T('statusHint');
        $('settingsHint').innerHTML = T('listHint');
        $('pinHeading').textContent = T('pinHeading');
        $('pinHint').innerHTML = T('pinHint');
        $('addHeading').textContent = T('addHeading');
        $('addIntro').textContent = T('addIntro');
        $('addHint').innerHTML = T('addHint');
    }

    // navigator.language usually follows the TV's menu language; the system
    // locale is the authority where it is available.
    function followTvLanguage() {
        try {
            tizen.systeminfo.getPropertyValue('LOCALE', function (locale) {
                if (T.setLang(locale && locale.language)) {
                    applyText();
                    if (screen === 'splash') $('splashScript').textContent = splashLabel();
                }
            }, function () { });
        } catch (e) { /* desktop */ }
    }

    // ---- screens -------------------------------------------------------------

    function show(name) {
        screen = name;
        var all = ['splash', 'loading', 'settings', 'pin', 'addModule', 'status'];
        for (var i = 0; i < all.length; i++) $(all[i]).className = 'screen' + (all[i] === name ? '' : ' hidden');
        if (name !== 'splash') stopSplash();
        if (name !== 'settings') { listToken++; listRedraw = null; }
        if (name !== 'addModule') $('addUrl').blur();
        if (name !== 'loading' && watchdog) { clearTimeout(watchdog); watchdog = null; }
    }

    function sourceLabel(settings) {
        if (!settings || settings.source !== 'npm') return 'TizenTube (bundled)';
        return 'TizenTube ' + (settings.version === 'latest' ? 'latest' : settings.version) + ' from npm';
    }

    function moduleSettings() {
        return (lastState && lastState.moduleSettings) || { custom: [], max: 0, locked: false };
    }

    function builtInSetting(id) {
        return moduleSettings()[id] || { source: 'off', version: 'latest', bundled: null };
    }

    function modulesLabel() {
        var m = moduleSettings();
        var parts = [];
        for (var b = 0; b < BUILT_IN.length; b++) if (builtInSetting(BUILT_IN[b].id).source !== 'off') parts.push(BUILT_IN[b].name);
        var enabled = 0;
        for (var i = 0; i < m.custom.length; i++) if (m.custom[i].enabled) enabled++;
        if (enabled) parts.push(T('nModules', { n: enabled }));
        return parts.length ? parts.join(' + ') : T('noModules');
    }

    function splashLabel() {
        return sourceLabel(lastState && lastState.settings) + ' · ' + modulesLabel();
    }

    function startSplash() {
        show('splash');
        modPin = null;
        $('splashScript').textContent = splashLabel();
        splashStart = Date.now();
        stopSplash();
        splashTimer = setInterval(function () {
            var p = Math.min(1, (Date.now() - splashStart) / SPLASH_MS);
            $('splashBar').style.width = Math.round(p * 100) + '%';
            if (p >= 1) {
                stopSplash();
                launch();
            }
        }, 50);
    }

    function stopSplash() {
        if (splashTimer) { clearInterval(splashTimer); splashTimer = null; }
    }

    function showLoading(text) {
        show('loading');
        $('loadingText').textContent = text || 'Starting YouTube…';
        if (watchdog) clearTimeout(watchdog);
        watchdog = setTimeout(function () {
            // Still on this page: the hand-over to YouTube did not happen.
            request('GET', '/api/state', null, function (err, s) {
                if (!err && s.phase === 'error') return showStatus(s);
                request('POST', '/api/reset', null, function () {
                    showStatus(s || {}, 'YouTube did not open within ' + (LOADING_WATCHDOG_MS / 1000) + ' s.');
                });
            });
        }, LOADING_WATCHDOG_MS);
    }

    function showStatus(s, extraError) {
        show('status');
        s = s || {};
        var failed = s.phase === 'error' || extraError;
        $('statusTitle').textContent = failed ? 'YT Mod could not start' : 'YT Mod status';
        var err = extraError || s.error || '';
        $('statusError').className = err ? 'error' : 'hidden';
        $('statusError').textContent = err;
        var icons = { ok: '✓', fail: '✗', pending: '·', skip: '–' };
        var html = '';
        var steps = s.steps || [];
        for (var i = 0; i < steps.length; i++) {
            var st = steps[i];
            html += '<div class="step ' + st.status + '"><span class="icon">' + icons[st.status] + '</span>' + esc(st.label) +
                (st.detail && st.detail !== err ? '<span class="detail">' + esc(st.detail) + '</span>' : '') + '</div>';
        }
        $('steps').innerHTML = html;
        var lines = [];
        var log = s.log || [];
        for (var j = Math.max(0, log.length - 10); j < log.length; j++) lines.push(log[j].t.slice(11, 19) + '  ' + log[j].msg);
        $('statusLog').textContent = lines.join('\n') || 'No log yet.';
    }

    // ---- the list screen (shared by TizenTube source and Modules) ----------------

    // items: [{ label, tag, current, run() | action: 'start' | settings: {...} }]
    // note is HTML. Returns a token that is still current() while this list shows.
    function setList(heading, intro, items, note, back, redraw) {
        show('settings');
        $('settingsHeading').textContent = heading;
        $('settingsIntro').textContent = intro;
        settingsItems = items;
        if (settingsFocus >= items.length) settingsFocus = Math.max(0, items.length - 1);
        listBack = back;
        listRedraw = redraw || null;
        renderSettings(note || '');
        return ++listToken;
    }

    function renderSettings(note) {
        var visible = 9;
        var start = Math.max(0, Math.min(settingsFocus - 4, settingsItems.length - visible));
        var html = '';
        for (var i = start; i < Math.min(settingsItems.length, start + visible); i++) {
            var it = settingsItems[i];
            html += '<div class="item' + (i === settingsFocus ? ' focus' : '') + (it.current ? ' current' : '') + '">' +
                '<span class="name">' + esc(it.label) + '</span><span class="tag">' + esc(it.tag || '') + '</span></div>';
        }
        $('settingsList').innerHTML = html;
        if (note !== undefined) $('settingsNote').innerHTML = note;
    }

    function markCurrent(index) {
        for (var i = 0; i < settingsItems.length; i++) settingsItems[i].current = i === index;
    }

    function chooseSetting() {
        var it = settingsItems[settingsFocus];
        if (!it) return;
        if (it.run) return it.run();
        if (it.action === 'start') return launch();
        request('POST', '/api/settings', it.settings, function (err, res) {
            if (err) return renderSettings('Could not save: ' + esc(err.message));
            if (lastState) lastState.settings = res.settings;
            markCurrent(settingsFocus);
            renderSettings('Saved. YouTube will use ' + esc(sourceLabel(res.settings)) + '.');
        });
    }

    // ---- TizenTube source ----------------------------------------------------------

    var SOURCE_HEADING = 'Userscript source';
    var SOURCE_INTRO = 'Pick which TizenTube build to inject. "Bundled" always works offline; npm versions are downloaded once and cached.';

    // Switches between the two ways to open YouTube.
    function launchModeItem() {
        function tag() { return lastState && lastState.settings.launch === 'window' ? T('on') : T('off'); }
        var item = { label: T('windowMode'), tag: tag() };
        item.run = function () {
            var on = lastState && lastState.settings.launch === 'window';
            request('POST', '/api/settings', { launch: on ? 'debug' : 'window' }, function (err, res) {
                if (!err && lastState) lastState.settings = res.settings;
                // The list may have been rebuilt meanwhile, with the npm versions.
                modeItem.tag = tag();
                if (settingsItems.indexOf(modeItem) === -1 || screen !== 'settings') return;
                renderSettings(esc(err ? err.message : T(on ? 'windowModeOff' : 'windowModeOn')));
            });
        };
        modeItem = item;
        return item;
    }

    function openSettings() {
        settingsFocus = 0;
        var token = setList(SOURCE_HEADING, SOURCE_INTRO, [{ label: '▶  Start YouTube', action: 'start' }, launchModeItem()], 'Loading versions from npm…', startSplash);
        request('GET', '/api/versions', null, function (err, v) {
            if (token !== listToken) return;
            v = v || {};
            var current = (lastState && lastState.settings) || { source: 'bundled', version: 'latest' };
            var items = [{ label: '▶  Start YouTube', action: 'start' }, launchModeItem()];
            items.push({ label: 'Bundled', tag: v.bundled ? 'TizenTube ' + v.bundled + ' · offline' : 'offline', settings: { source: 'bundled', version: 'latest' }, current: current.source !== 'npm' });
            items.push({ label: 'Latest from npm', tag: v.latest ? 'now ' + v.latest : '', settings: { source: 'npm', version: 'latest' }, current: current.source === 'npm' && current.version === 'latest' });
            var versions = v.versions || [];
            for (var i = 0; i < versions.length; i++) {
                items.push({ label: 'TizenTube ' + versions[i], tag: versions[i] === v.bundled ? 'same as bundled' : 'npm', settings: { source: 'npm', version: versions[i] }, current: current.source === 'npm' && current.version === versions[i] });
            }
            setList(SOURCE_HEADING, SOURCE_INTRO, items, err || v.error ? 'Could not reach npm (' + esc((err && err.message) || v.error) + '). Bundled still works.' : '', startSplash);
        });
    }

    // ---- modules -------------------------------------------------------------------

    function openModules() {
        settingsFocus = 0;
        if (moduleSettings().locked && modPin === null) {
            return askPin('pinIntro', '/api/modules/unlock', {}, startSplash, function (pin, res) {
                modPin = pin;
                if (lastState) lastState.moduleSettings = res.modules;
                showModules();
            });
        }
        showModules();
    }

    // Returns a token that is still current while the pad is open for this.
    function openPad(intro, onCancel, onDone) {
        show('pin');
        $('pinIntro').textContent = T(intro);
        PinPad.open({ onCancel: onCancel, onDone: onDone });
        return ++padToken;
    }

    // For the first PIN and for another one; to get here the old one was entered.
    function choosePin(row) {
        function back() { showModules('', row); }
        openPad('pinNew', back, function (first) {
            var token = openPad('pinRepeat', back, function (second) {
                if (second !== first) {
                    choosePin(row);
                    return PinPad.error(T('pinMismatch'));
                }
                request('POST', '/api/modules/pin', { pin: modPin, newPin: first, key: key() }, function (err, res) {
                    if (!err) {
                        modPin = first;
                        if (lastState) lastState.moduleSettings = res.modules;
                    }
                    var refused = !!(err && res && res.code === 'pin');
                    if (screen !== 'pin' || token !== padToken) return answeredLate(err ? err.message : T('pinSaved'), refused);
                    if (!err) return showModules(esc(T('pinSaved')), row);
                    if (refused) return pinRefused();
                    PinPad.error(err.message);
                });
            });
        });
    }

    // POSTs body with the PIN that is entered, until it is right.
    function askPin(intro, path, body, onCancel, onRight) {
        var token = openPad(intro, onCancel, function (pin) {
            body.pin = pin;
            request('POST', path, body, function (err, res) {
                if (screen !== 'pin' || token !== padToken) return;
                if (err) return PinPad.error(err.message);
                onRight(pin, res);
            });
        });
    }

    // The outcome of a change, after the person left the screen they made it on.
    // They are not pulled back to it, but what they look at now must not lie:
    // the start screen and any other modules list show the outcome.
    function answeredLate(text, pinWasRefused) {
        if (pinWasRefused) forgetPin();
        if (screen === 'splash') $('splashScript').textContent = splashLabel();
        else if (screen === 'settings' && listRedraw) {
            if (pinWasRefused) openModules();
            else listRedraw(esc(text));
        }
    }

    // POSTs a module change with the PIN; on success the state is updated and
    // done(modules) runs, on failure the list's note shows why.
    function postModules(path, body, done) {
        var token = listToken;
        body.pin = modPin;
        request('POST', path, body, function (err, res) {
            if (!err && lastState) lastState.moduleSettings = res.modules;
            var needsPin = !!(err && res && res.code === 'pin');
            if (token !== listToken) return answeredLate(err ? err.message : T('saved'), needsPin);
            if (err) {
                if (needsPin) return pinRefused();
                return renderSettings(esc(err.message));
            }
            done(res.modules);
        });
    }

    // The service wants a PIN we do not have or no longer have right: one was
    // set or changed inside YouTube since this page loaded its state.
    function forgetPin() {
        modPin = null;
        if (lastState && lastState.moduleSettings) lastState.moduleSettings.locked = true;
    }

    function pinRefused() {
        forgetPin();
        openModules();
    }

    function builtInTag(st) {
        if (st.source === 'off') return T('off');
        if (st.source === 'bundled') return T('on') + ' · ' + T('stBundled').toLowerCase() + (st.bundled ? ' ' + st.bundled : '');
        return T('on') + ' · GitHub ' + st.version;
    }

    function showModules(note, focus) {
        var m = moduleSettings();
        var items = [];
        function builtInRow(mod, index) {
            return { label: mod.name, tag: builtInTag(builtInSetting(mod.id)), run: function () { openBuiltIn(mod, index); } };
        }
        for (var b = 0; b < BUILT_IN.length; b++) items.push(builtInRow(BUILT_IN[b], b));
        function customRow(c, index) {
            return { label: c.name, tag: c.enabled ? T('on') : T('off'), run: function () { openCustom(c.id, index); } };
        }
        for (var i = 0; i < m.custom.length; i++) items.push(customRow(m.custom[i], BUILT_IN.length + i));
        if (m.custom.length < m.max) items.push({ label: T('addModule'), tag: m.custom.length + '/' + m.max, run: openAdd });
        var pinRow = items.length;
        items.push({ label: T('pinHeading'), tag: m.locked ? T('pinChange') : T('pinNone'), run: function () { choosePin(pinRow); } });
        if (focus !== undefined) settingsFocus = focus;
        setList(T('modulesHeading'), T('modulesIntro'), items, note || '', startSplash, function (n) { showModules(n, settingsFocus); });
    }

    function openBuiltIn(mod, row) {
        settingsFocus = 0;
        function back() { showModules('', row); }
        function build(v, note) {
            var cur = builtInSetting(mod.id);
            var github = cur.source === 'github';
            var items = [
                { label: T('stOff'), value: { source: 'off', version: 'latest' }, current: cur.source === 'off' },
                { label: T('stBundled'), tag: (v.bundled ? v.bundled + ' · ' : '') + T('offline'), value: { source: 'bundled', version: 'latest' }, current: cur.source === 'bundled' },
                { label: T('stLatest'), tag: v.latest ? T('now', { v: v.latest }) : '', value: { source: 'github', version: 'latest' }, current: github && cur.version === 'latest' }
            ];
            var versions = v.versions || [];
            for (var i = 0; i < versions.length; i++) {
                items.push({ label: mod.name + ' ' + versions[i], tag: versions[i] === v.bundled ? T('sameAsBundled') : 'GitHub', value: { source: 'github', version: versions[i] }, current: github && cur.version === versions[i] });
            }
            function choose(index) {
                return function () {
                    var change = {};
                    change[mod.id] = items[index].value;
                    postModules('/api/modules', change, function () {
                        markCurrent(index);
                        renderSettings(esc(T('saved')));
                    });
                };
            }
            for (var j = 0; j < items.length; j++) items[j].run = choose(j);
            // `token` follows every rebuild of this list, so the versions
            // below still land after a redraw.
            token = setList(mod.name, T(mod.intro), items, note, back, function (n) { build(v, n); });
        }
        var token;
        build({ bundled: builtInSetting(mod.id).bundled }, esc(T('loadingGithub')));
        request('GET', '/api/modules/versions?id=' + mod.id, null, function (err, v) {
            if (token !== listToken) return;
            v = v || {};
            if (!v.bundled) v.bundled = builtInSetting(mod.id).bundled;
            build(v, err || v.error ? esc(T('noGithub', { e: (err && err.message) || v.error })) : '');
        });
    }

    function openCustom(id, row) {
        var m = moduleSettings();
        var c = null;
        for (var i = 0; i < m.custom.length; i++) if (m.custom[i].id === id) c = m.custom[i];
        if (!c) return showModules();
        settingsFocus = 0;
        var items = [
            {
                label: c.enabled ? T('turnOff') : T('turnOn'),
                run: function () {
                    postModules('/api/modules', { custom: { id: id, enabled: !c.enabled } }, function () { showModules('', row); });
                }
            },
            {
                label: T('remove'),
                run: function () {
                    postModules('/api/modules', { custom: { id: id, remove: true } }, function () { showModules(esc(T('removed', { name: c.name })), 0); });
                }
            }
        ];
        setList(c.name, c.url, items, '', function () { showModules('', row); }, function () { openCustom(id, row); });
    }

    function openAdd() {
        show('addModule');
        adding = false;
        $('addNote').textContent = '';
        var input = $('addUrl');
        input.value = URL_PREFIX;
        // Focus opens the TV's on-screen keyboard.
        input.focus();
        try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) { /* type=url on old engines */ }
    }

    function submitAdd() {
        var url = $('addUrl').value.replace(/^\s+|\s+$/g, '');
        if (adding || !url || url === URL_PREFIX) return;
        adding = true;
        $('addNote').textContent = T('adding');
        request('POST', '/api/modules/add', { pin: modPin, url: url }, function (err, res) {
            adding = false;
            if (screen !== 'addModule') return;
            if (err) {
                if (res && res.code === 'pin') return pinRefused();
                $('addNote').textContent = err.message;
                return;
            }
            if (lastState) lastState.moduleSettings = res.modules;
            var list = res.modules.custom;
            showModules(esc(T('added', { name: list[list.length - 1].name })), BUILT_IN.length + list.length - 1);
        });
    }

    // ---- flow --------------------------------------------------------------------

    // Tells the service that this is the YT Mod launcher and not another app:
    // only this app can read its own storage.
    function key() {
        if (launcherKey) return launcherKey;
        try { launcherKey = localStorage.getItem(LAUNCHER_KEY); } catch (e) { /* no storage: a new one each time */ }
        if (!/^[0-9a-f]{32}$/.test(launcherKey || '')) {
            var bytes = crypto.getRandomValues(new Uint8Array(16));
            launcherKey = '';
            for (var i = 0; i < bytes.length; i++) launcherKey += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
        }
        keepKey();
        return launcherKey;
    }

    function keepKey() {
        try { localStorage.setItem(LAUNCHER_KEY, launcherKey); } catch (e) { /* no storage */ }
    }

    // Always with the key: the settings may not have arrived yet, and only the
    // service knows for sure which way it is.
    function launch() { launchWith({ key: key() }); }

    // The service does not know this launcher (yet), and there is a PIN.
    function pairLauncher() {
        askPin('pinIntroWindow', '/api/window/pair', { key: key() }, function () { launchWith({ debug: true }); }, launch);
    }

    function launchWith(options) {
        showLoading('Checking setup…');
        request('POST', '/api/launch', options, function (err, res) {
            if (err) {
                if (res && res.state) lastState = res.state;
                if (res && res.code === 'key') return pairLauncher();
                return showStatus(lastState, lastState && lastState.phase === 'error' ? null : err.message);
            }
            showLoading('Starting YouTube…');
            if (res.window) return openInWindow(res.window);
            // The service relaunches this app in debug mode once it has exited.
            setTimeout(exitApp, 150);
        });
    }

    function openInWindow(job) {
        function report(path, body) {
            body.token = job.token;
            request('POST', path, body, function () { /* the service logs what it refuses */ });
        }
        if (youtube) youtube.stop();
        youtube = window.YtWindow.start(job, {
            opened: function () { show('youtube'); },
            result: function (results) { report('/api/window/result', { results: results }); },
            state: function (id, json, retry) {
                // YouTube's "Reset app" empties the storage it shares with this page.
                keepKey();
                request('POST', '/api/window/state', { token: job.token, id: id, state: json }, function (err, res) {
                    if (err && !res) retry();
                });
            },
            closed: exitApp,
            failed: function (message) {
                youtube = null;
                // In the log first: the status screen shows it if the other way fails too.
                request('POST', '/api/window/result', { token: job.token, error: message }, function () { launchWith({ debug: true }); });
            }
        });
    }

    function decide(s) {
        lastState = s;
        var p = s.phase;
        if (p === 'debugging' || p === 'connecting' || p === 'handover') {
            // We are the debug-mode instance; DevTools is about to take over.
            showLoading('Starting YouTube…');
            pollWhileLoading();
            return;
        }
        if (p === 'error' && Date.now() - s.updatedAt < 120000) return showStatus(s);
        startSplash();
    }

    function pollWhileLoading() {
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = setInterval(function () {
            if (screen !== 'loading') { clearInterval(pollTimer); pollTimer = null; return; }
            request('GET', '/api/state', null, function (err, s) {
                if (!err && s.phase === 'error') {
                    clearInterval(pollTimer);
                    pollTimer = null;
                    lastState = s;
                    showStatus(s);
                }
            });
        }, 1000);
    }

    function waitForService(tries) {
        request('GET', '/api/state', null, function (err, s) {
            if (!err) return decide(s);
            if (tries <= 0) return showStatus({}, 'The YT Mod service did not start. Reinstall the app or restart the TV.');
            setTimeout(function () { waitForService(tries - 1); }, 300);
        });
    }

    // ---- keys ----------------------------------------------------------------------

    document.addEventListener('keydown', function (e) {
        var k = e.keyCode;
        var back = k === KEY.BACK || k === KEY.ESC;
        var source = k === KEY.UP || k === KEY.GREEN || k === KEY.G;
        var modules = k === KEY.DOWN || k === KEY.RED || k === KEY.R;
        if (screen === 'splash') {
            if (back) { e.preventDefault(); return exitApp(); }
            if (source) { e.preventDefault(); return openSettings(); }
            if (modules) { e.preventDefault(); return openModules(); }
            if (k === KEY.ENTER) { stopSplash(); return launch(); }
        } else if (screen === 'settings') {
            e.preventDefault();
            if (back) return listBack ? listBack() : startSplash();
            if (k === KEY.UP) { settingsFocus = Math.max(0, settingsFocus - 1); return renderSettings(); }
            if (k === KEY.DOWN) { settingsFocus = Math.min(settingsItems.length - 1, settingsFocus + 1); return renderSettings(); }
            if (k === KEY.ENTER) return chooseSetting();
        } else if (screen === 'pin') {
            e.preventDefault();
            PinPad.key(k);
        } else if (screen === 'addModule') {
            // Every other key belongs to the text field (and the TV keyboard).
            if (back || k === KEY.IME_CANCEL) { e.preventDefault(); return showModules(); }
            if (k === KEY.IME_DONE) { e.preventDefault(); return submitAdd(); }
            // OK on the untouched field opens the TV keyboard; once there is
            // an address, it adds the module.
            if (k === KEY.ENTER && $('addUrl').value !== URL_PREFIX) { e.preventDefault(); return submitAdd(); }
        } else if (screen === 'status') {
            e.preventDefault();
            if (back) return exitApp();
            if (k === KEY.ENTER) return launch();
            if (source) return openSettings();
            if (modules) return openModules();
        } else if (screen === 'loading') {
            if (back) { e.preventDefault(); exitApp(); }
        }
    });

    applyText();
    followTvLanguage();
    registerKeys();
    keepScreenOn();
    startService();
    showLoading('Starting…');
    waitForService(40);
})();
