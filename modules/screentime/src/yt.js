/* Screen Time's contact points with YouTube TV: the <video> element, leaving
 * the app, and an entry in YouTube's own Settings page.
 *
 * The Settings entry copies what TizenTube does (JSON.parse is wrapped to add
 * a category to the settings response, resolveCommand is wrapped to catch the
 * entry's command). It leans on YouTube internals and can stop working when
 * YouTube changes; the YELLOW button does not depend on it.
 */
(function (ST) {
    'use strict';

    var CATEGORY_ID = 'ytmod_screentime_category';
    // Not `customAction`: TizenTube's resolveCommand wrapper claims every
    // customAction, known or not, so ours would never be reached.
    var COMMAND_KEY = 'ytmodScreenTime';

    function findVideo(doc) {
        var list = doc.getElementsByTagName('video');
        for (var i = 0; i < list.length; i++) {
            if (list[i].currentSrc || list[i].src || list[i].srcObject) return list[i];
        }
        return null;
    }

    // What core.tick() wants to know about the video on screen, or null.
    function videoInfo(win) {
        var v = findVideo(win.document);
        if (!v || !v.readyState) return null;
        var m = /[?&]v=([\w-]+)/.exec(String(win.location.hash || '') + String(win.location.search || ''));
        var rate = v.playbackRate > 0 ? v.playbackRate : 1;
        var left = (v.duration - v.currentTime) / rate;
        return {
            id: m ? m[1] : String(v.currentSrc || v.src || 'video'),
            playing: !v.paused && !v.ended,
            ended: !!v.ended,
            // NaN (duration unknown) and Infinity (live) both mean "not ending soon".
            leftSec: left === left ? left : Infinity
        };
    }

    // Pauses whatever plays; returns true if something was playing.
    function pauseAll(doc) {
        var list = doc.getElementsByTagName('video');
        var paused = false;
        for (var i = 0; i < list.length; i++) {
            if (!list[i].paused) {
                try { list[i].pause(); paused = true; } catch (e) { /* keep going */ }
            }
        }
        return paused;
    }

    function resume(doc) {
        var v = findVideo(doc);
        if (!v) return;
        try {
            var p = v.play();
            if (p && p.catch) p.catch(function () { /* autoplay refused */ });
        } catch (e) { /* not playable */ }
    }

    function exitApp(win) {
        try { win.tizen.application.getCurrentApplication().exit(); return; } catch (e) { /* not a Tizen page */ }
        try { win.close(); } catch (e2) { /* nothing else to try */ }
    }

    function text(value) { return { runs: [{ text: value }] }; }

    function buildCategory(labels) {
        var endpoint = {};
        endpoint[COMMAND_KEY] = { action: 'OPEN' };
        return {
            settingCategoryCollectionRenderer: {
                items: [{
                    settingActionRenderer: {
                        title: text(labels.title),
                        serviceEndpoint: endpoint,
                        summary: text(labels.summary),
                        trackingParams: 'null',
                        actionLabel: text(labels.title),
                        itemId: 'ytmod_screentime_open',
                        thumbnail: { thumbnails: [{ url: 'https://www.gstatic.com/ytlr/img/parent_code.png' }] }
                    }
                }],
                // No category title: it would only repeat the entry's own name
                // as a heading above it.
                categoryId: CATEGORY_ID,
                focused: false,
                trackingParams: 'null'
            }
        };
    }

    function categoryId(item) {
        return item && item.settingCategoryCollectionRenderer ? item.settingCategoryCollectionRenderer.categoryId : null;
    }

    // Adds the entry to a parsed settings response; anything else is left alone.
    function addToSettings(parsed, labels) {
        if (!parsed || typeof parsed !== 'object' || !parsed.title || !parsed.title.runs) return false;
        var items = parsed.items;
        if (!Array.isArray(items)) return false;
        var isSettings = false;
        var after = -1;
        for (var i = 0; i < items.length; i++) {
            var id = categoryId(items[i]);
            if (id === null) continue;
            isSettings = true;
            if (id === CATEGORY_ID) return false;
            if (id === 'tizentube_category') after = i;
        }
        if (!isSettings) return false;
        items.splice(after + 1, 0, buildCategory(labels));
        return true;
    }

    // win: the window (or a stand-in with JSON and _yttv, in tests).
    // opts: { labels: function () -> { title, summary }, onOpen: function () }
    function installSettingsEntry(win, opts) {
        var result = { parse: false, commands: 0 };

        try {
            var original = win.JSON.parse;
            var wrapped = function () {
                var parsed = original.apply(this, arguments);
                try { addToSettings(parsed, opts.labels()); } catch (e) { /* leave the response as it was */ }
                return parsed;
            };
            win.JSON.parse = wrapped;
            result.parse = true;
        } catch (e) { /* JSON not writable here */ }

        // YouTube TV keeps its own JSON references and creates its command
        // resolver after the page starts, so look again for a while.
        function patchInstances() {
            var yttv = win._yttv;
            if (!yttv) return;
            for (var key in yttv) {
                var entry = yttv[key];
                if (!entry) continue;
                try {
                    if (result.parse && entry.JSON && entry.JSON.parse && entry.JSON.parse !== win.JSON.parse) {
                        entry.JSON.parse = win.JSON.parse;
                    }
                    var inst = entry.instance;
                    if (inst && typeof inst.resolveCommand === 'function' && !inst.__ytmodScreenTime) {
                        inst.__ytmodScreenTime = true;
                        inst.resolveCommand = wrapResolve(inst.resolveCommand);
                        result.commands++;
                    }
                } catch (e) { /* this entry is not what we expected */ }
            }
        }

        function wrapResolve(previous) {
            return function (command) {
                if (command && command[COMMAND_KEY]) {
                    try { opts.onOpen(); } catch (e) { /* the UI reports its own errors */ }
                    return true;
                }
                return previous.apply(this, arguments);
            };
        }

        result.patch = patchInstances;
        patchInstances();
        return result;
    }

    ST.yt = {
        videoInfo: videoInfo,
        pauseAll: pauseAll,
        resume: resume,
        exitApp: exitApp,
        addToSettings: addToSettings,
        installSettingsEntry: installSettingsEntry,
        CATEGORY_ID: CATEGORY_ID,
        COMMAND_KEY: COMMAND_KEY
    };
})(typeof __ST !== 'undefined' ? __ST : module.exports);
