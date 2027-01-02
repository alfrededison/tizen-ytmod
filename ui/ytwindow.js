/* Window mode: YouTube TV in a window of this app instead of a relaunch in
 * debug mode. Plain ES5.
 *
 *   fetch youtube.com/tv -> window.open('about:blank') -> document.write the
 *   page with one <script> of ours first in <head>. That one gives the window
 *   YouTube's address and runs the modules and TizenTube, before any script of
 *   YouTube's own.
 *
 * The window shares this page's origin, so this page can look into it: it
 * reads the scripts' outcomes and the built-in modules' states from there, and sees
 * when YouTube reloads itself. Such a page comes straight from youtube.com,
 * without our scripts, so it is replaced by a new window at the same address.
 *
 * The technique (window, written page, replaceState) is that of youtube-dummy
 * and UltimatiumTube; see NOTICE.
 */
(function () {
    'use strict';

    var WATCH_MS = 500;
    var SYNC_MS = 5000;
    var OUTCOME_MS = 30000;
    var FETCH_MS = 20000;
    // More reloads than this in a row, and something reloads every page we
    // write: give up instead of flickering for ever.
    var MAX_REOPENS = 5;
    var REOPEN_SPAN_MS = 60000;

    var windows = 0;        // for a new name each time: one still closing must not be handed back

    function fetchPage(url, cb) {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', url, true);
        xhr.timeout = FETCH_MS;
        xhr.onload = function () {
            if (xhr.status !== 200) return cb(new Error('YouTube answered HTTP ' + xhr.status));
            cb(null, xhr.responseText);
        };
        xhr.onerror = function () { cb(new Error('YouTube is not reachable')); };
        xhr.ontimeout = function () { cb(new Error('YouTube did not answer in ' + (FETCH_MS / 1000) + ' s')); };
        xhr.send();
    }

    // Our script must be the first of the page. Null if this is not a page.
    function withBoot(html) {
        var head = /<head(\s[^>]*)?>/i.exec(html);
        if (!head) return null;
        var at = head.index + head[0].length;
        return html.slice(0, at) + '<script>window.opener.__ytmodBoot(window)</script>' + html.slice(at);
    }

    // Opened from a click handler, like the apps this is known to work in: an
    // engine may only allow a window for one.
    function openWindow() {
        var opened = null;
        function onClick() {
            try {
                opened = window.open('about:blank', 'youtube' + (++windows), 'scrollbars=no,resizable=no,status=no,location=no,toolbar=no,menubar=no');
            } catch (e) { opened = null; }
        }
        document.body.addEventListener('click', onClick);
        document.body.click();
        document.body.removeEventListener('click', onClick);
        return opened;
    }

    function closeWindow(win) {
        if (!win) return;
        // YouTube may ask to stay when it is closed.
        try { win.onbeforeunload = null; } catch (e) { /* no longer ours to touch */ }
        try { win.close(); } catch (e2) { /* gone already */ }
    }

    // job: what the service answered to /api/launch: { token, url, toast,
    //      scripts: [{ id, key, code, failToast, required }] }; the built-in
    //      modules also have { hostName, host, api }, see service/lib/modules.js
    // on:  opened()         YouTube is written and our scripts are in it
    //      result(results)  { <script id>: error or null }, once per page
    //      state(id, json, retry) a module's state changed; retry() if it did not arrive
    //      closed()         YouTube closed its window
    //      failed(message)  it does not work here; the window is closed again
    // Returns { stop() }.
    function start(job, on) {
        var child = null;
        var timer = null;
        var over = false;
        var writtenAt = 0;
        var syncedAt = 0;
        var pages = 0;          // written so far
        var results = null;     // of the page on screen; null once reported
        var reopens = [];       // when
        var builtIns = job.scripts.filter(function (s) { return s.host; });
        var unsent = {};        // module id -> a state that did not reach the service
        var sends = {};         // module id -> how many states were sent

        function stop() {
            over = true;
            if (timer) clearInterval(timer);
            document.removeEventListener('visibilitychange', toFront);
            closeWindow(child);
            child = null;
        }

        function fail(message) {
            if (over) return;
            stop();
            on.failed(message);
        }

        function write(suffix) {
            fetchPage(job.url, function (err, html) {
                if (over) return;
                if (err) return fail(err.message);
                var page = withBoot(html);
                if (!page) return fail('YouTube sent something that is not its TV page');
                var opened = openWindow();
                if (!opened) return fail('The TV did not open a window');
                child = opened;
                var problem = 'our script did not run in it';
                // Called by the page itself, while it is being written.
                window.__ytmodBoot = function (win) {
                    try {
                        win.history.replaceState({}, '', job.url + suffix);
                        win.__ytmodToken = job.token;
                        builtIns.forEach(function (s) { win[s.hostName] = s.host; });
                        win.addEventListener('pagehide', function () { left(win); });
                        problem = null;
                    } catch (e) {
                        problem = String(e && e.message || e);
                        return;
                    }
                    // Each one records its own outcome, except one that does not parse.
                    for (var i = 0; i < job.scripts.length; i++) {
                        var s = job.scripts[i];
                        try { win.eval(s.code); } catch (e2) { win[s.key] = { status: 'error', error: String(e2) }; }
                        var o = win[s.key];
                        if (s.required && (!o || o.status === 'error')) {
                            problem = s.id + ' failed: ' + String(o && o.error).split('\n')[0];
                            return;
                        }
                    }
                };
                try {
                    child.document.open();
                    child.document.write(page);
                    child.document.close();
                } catch (e) { problem = String(e && e.message || e); }
                delete window.__ytmodBoot;
                if (problem) return fail('The window could not be used: ' + problem);
                writtenAt = syncedAt = Date.now();
                results = {};
                pages++;
                toFront();
                if (pages === 1) on.opened();
                timer = setInterval(watch, WATCH_MS);
            });
        }

        function toFront() {
            if (document.hidden || !child) return;
            try { child.focus(); } catch (e) { /* nothing to bring forward */ }
        }

        // The page is being left: closed, or YouTube loads itself again. This
        // window may count as hidden behind YouTube, and an engine then slows
        // its interval down, to once a minute at worst. Single timers started
        // from an event stay within a second.
        function left(win) {
            sync();
            function look() { if (!over && timer && child === win) watch(); }
            setTimeout(look, 0);
            setTimeout(look, 300);
            setTimeout(look, 1500);
        }

        // Is the page in the window still the one we wrote?
        function isOurs() {
            try { return child.__ytmodToken === job.token; } catch (e) { return false; }
        }

        function watch() {
            if (child.closed) {
                stop();
                return on.closed();
            }
            if (!isOurs()) return reopen();
            if (results) collect();
            if (Date.now() - syncedAt >= SYNC_MS) sync();
        }

        // YouTube loaded itself again (after signing in, for one). Never written
        // over in place: that page has youtube.com's own storage, not the one
        // the account was just saved in.
        function reopen() {
            clearInterval(timer);
            timer = null;
            var suffix = '';
            try { suffix = child.location.search + child.location.hash; } catch (e) { /* not readable: the start page */ }
            closeWindow(child);
            child = null;
            var now = Date.now();
            reopens = reopens.filter(function (t) { return now - t < REOPEN_SPAN_MS; });
            reopens.push(now);
            if (reopens.length > MAX_REOPENS) return fail('YouTube keeps reloading itself');
            write(suffix);
        }

        function show(toast) {
            try { child.eval(toast); } catch (e) { /* only a message */ }
        }

        function collect() {
            var late = Date.now() - writtenAt > OUTCOME_MS;
            var open = 0;
            for (var i = 0; i < job.scripts.length; i++) {
                var s = job.scripts[i];
                if (results[s.id] !== undefined) continue;
                var o = child[s.key] || {};
                if (o.status === 'ok') results[s.id] = null;
                else if (o.status === 'error' || late) {
                    results[s.id] = String(o.error || 'The page never got a <body>').slice(0, 1000);
                    show(s.failToast);
                } else open++;
            }
            if (open) return;
            if (pages === 1 && !results.tizentube) show(job.toast);
            var done = results;
            results = null;
            on.result(done);
        }

        function sync() {
            syncedAt = Date.now();
            builtIns.forEach(syncModule);
        }

        function syncModule(s) {
            var json = null;
            try { json = child[s.api] ? child[s.api].takeDirty() : null; } catch (e) { /* next time */ }
            if (typeof json === 'string') {
                // The next page we write starts from here.
                try { s.host.seed = JSON.parse(json); } catch (e2) { return; }
            } else json = unsent[s.id];
            if (typeof json !== 'string') return;
            unsent[s.id] = null;
            var n = sends[s.id] = (sends[s.id] || 0) + 1;
            on.state(s.id, json, function () {
                // Not over a newer one, which may have arrived.
                if (sends[s.id] === n) unsent[s.id] = json;
            });
        }

        // The modules say when they saved; looking every SYNC_MS is for
        // releases that do not yet.
        builtIns.forEach(function (s) { s.host.onSave = sync; });
        document.addEventListener('visibilitychange', toFront);
        write('');
        return { stop: stop };
    }

    window.YtWindow = { start: start };
})();
