'use strict';

// Modules: extra scripts injected into YouTube next to TizenTube.
//
//   - Screen Time (built in): "off", the copy bundled into the .wgt, or a
//     release from this repo on GitHub (tag screentime-vX.Y.Z, asset
//     screentime.js; "latest" or a pinned version), cached on the TV.
//   - Custom modules: a direct https URL to a .js file, downloaded on every
//     launch so edits arrive, with the last good copy kept for offline use.
//
// Like the TizenTube source, nothing here fails the launch: Screen Time falls
// back to the cache, then to the bundled copy; a custom module that cannot be
// loaded is skipped. Each result carries a `warning` that says so. One module
// failing, in whatever way, never takes another one with it.
//
// Unlike the TizenTube download, these do not retry without TLS verification
// when the certificate cannot be checked (strictTls): the digest of a Screen
// Time release comes over the same connection as the file, and a custom
// module has no digest at all, so the certificate is all that vouches for
// code that will run in the YouTube page. A TV with root certificates too
// old for GitHub keeps the bundled Screen Time.

var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var fetchLite = require('@tizen-toolbox/fetch-lite');
var scripts = require('./scripts');

var REPO = 'alfrededison/tizen-ytmod';
var TAG_RE = /^screentime-v(\d+\.\d+\.\d+)$/;
var ASSET = 'screentime.js';
var MAX_CUSTOM = 10;
var MAX_CUSTOM_BYTES = 5 * 1024 * 1024;

function httpError(status, message) {
    var e = new Error(message);
    e.status = status;
    return e;
}

// ---- Screen Time ---------------------------------------------------------------

function readBundled(bundledDir) {
    if (!bundledDir) return null;
    var file = path.join(bundledDir, 'screentime.js');
    if (!fs.existsSync(file)) return null;
    var meta = {};
    try { meta = JSON.parse(fs.readFileSync(path.join(bundledDir, 'screentime.meta.json'), 'utf8')); } catch (e) { /* optional */ }
    return { code: fs.readFileSync(file, 'utf8'), version: meta.version || '?' };
}

function cacheFile(cacheDir, name) {
    return cacheDir ? path.join(cacheDir, name) : null;
}

function readCache(cacheDir, name) {
    var f = cacheFile(cacheDir, name);
    if (!f || !fs.existsSync(f)) return null;
    return fs.readFileSync(f, 'utf8');
}

function writeCache(cacheDir, name, code) {
    var f = cacheFile(cacheDir, name);
    if (!f) return;
    try {
        if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir);
        fs.writeFileSync(f, code);
    } catch (e) { /* cache is best effort */ }
}

function newestCachedVersion(cacheDir) {
    if (!cacheDir || !fs.existsSync(cacheDir)) return null;
    var versions = fs.readdirSync(cacheDir).map(function (n) {
        var m = /^screentime-(\d+\.\d+\.\d+)\.js$/.exec(n);
        return m ? m[1] : null;
    }).filter(Boolean).sort(scripts.compareVersions);
    return versions.length ? versions[versions.length - 1] : null;
}

// Published Screen Time releases, newest first: [{ version, url, digest }].
function listReleases(log) {
    var url = fetchLite.githubApi('/repos/' + REPO + '/releases?per_page=100');
    return fetchLite.download(url, { accept: 'application/vnd.github+json', timeoutMs: 20000, strictTls: true }, log).then(function (buf) {
        var releases = JSON.parse(buf.toString('utf8'));
        if (!Array.isArray(releases)) throw new Error('Unexpected answer from GitHub');
        var out = [];
        for (var i = 0; i < releases.length; i++) {
            var r = releases[i];
            var m = TAG_RE.exec(r.tag_name || '');
            if (!m || r.draft || r.prerelease) continue;
            var assets = r.assets || [];
            for (var j = 0; j < assets.length; j++) {
                if (assets[j].name === ASSET) {
                    out.push({ version: m[1], url: assets[j].browser_download_url, digest: assets[j].digest || null });
                    break;
                }
            }
        }
        return out.sort(function (a, b) { return scripts.compareVersions(b.version, a.version); });
    });
}

function listVersions(opts) {
    opts = opts || {};
    return listReleases(opts.log).then(function (releases) {
        var versions = releases.map(function (r) { return r.version; });
        return { latest: versions[0] || null, versions: versions.slice(0, opts.limit || 15) };
    });
}

// GitHub reports "sha256:<hex>" for release assets; older entries have none.
function digestMatches(buf, digest) {
    var m = /^sha256:([0-9a-f]{64})$/i.exec(digest || '');
    if (!m) return true;
    return crypto.createHash('sha256').update(buf).digest('hex') === m[1].toLowerCase();
}

function screenTime(version, code, from, warning) {
    var suffix = from === 'bundled' ? ' (bundled)' : from === 'cache' ? ' (GitHub, cached)' : ' (GitHub)';
    return { id: 'screentime', label: 'Screen Time ' + version + suffix, version: version, from: from, code: code, warning: warning || null };
}

// setting: { source: 'off' | 'bundled' | 'github', version: 'latest' | 'x.y.z' }
// Resolves null when off. Never rejects: a child must not get an unlimited
// YouTube because a cache file could not be read.
function resolveScreenTime(setting, ctx) {
    if (!setting || setting.source === 'off') return Promise.resolve(null);
    return Promise.resolve().then(function () {
        return resolveScreenTimeFrom(setting, ctx);
    }).catch(function (err) {
        var why = 'Screen Time could not be loaded as configured (' + err.message + ')';
        try {
            var bundled = readBundled(ctx.bundledDir);
            if (bundled) return screenTime(bundled.version, bundled.code, 'bundled', why + '; using the bundled ' + bundled.version);
        } catch (e) { why += '; the bundled copy is unreadable too (' + e.message + ')'; }
        return { id: 'screentime', label: 'Screen Time', code: null, warning: why };
    });
}

function resolveScreenTimeFrom(setting, ctx) {
    var bundled = readBundled(ctx.bundledDir);

    function fromBundled(why) {
        if (bundled) return screenTime(bundled.version, bundled.code, 'bundled', why ? why + '; using the bundled ' + bundled.version : null);
        return { id: 'screentime', label: 'Screen Time', code: null, warning: (why ? why + '; ' : '') + 'this package has no bundled Screen Time' };
    }

    if (setting.source !== 'github') return Promise.resolve(fromBundled());

    var wanted = setting.version && setting.version !== 'latest' ? setting.version : 'latest';
    if (wanted !== 'latest') {
        // A pinned version never changes: no need to ask GitHub once it is here.
        var pinned = readCache(ctx.cacheDir, 'screentime-' + wanted + '.js');
        if (pinned) return Promise.resolve(screenTime(wanted, pinned, 'cache'));
    }

    return listReleases(ctx.log).then(function (releases) {
        var release = null;
        for (var i = 0; i < releases.length; i++) {
            if (wanted === 'latest' || releases[i].version === wanted) { release = releases[i]; break; }
        }
        if (!release) throw new Error(wanted === 'latest' ? 'no release found' : 'version ' + wanted + ' is not released');
        var cached = readCache(ctx.cacheDir, 'screentime-' + release.version + '.js');
        if (cached) return screenTime(release.version, cached, 'cache');
        if (ctx.log) ctx.log('Downloading Screen Time ' + release.version + ' from GitHub');
        return fetchLite.download(release.url, { timeoutMs: 30000, maxBytes: MAX_CUSTOM_BYTES, strictTls: true }, ctx.log).then(function (buf) {
            if (!digestMatches(buf, release.digest)) throw new Error('integrity check failed for ' + release.version);
            var code = buf.toString('utf8');
            writeCache(ctx.cacheDir, 'screentime-' + release.version + '.js', code);
            return screenTime(release.version, code, 'github');
        });
    }).catch(function (err) {
        var why = 'Could not fetch Screen Time ' + wanted + ' from GitHub (' + err.message + ')';
        var fallback = wanted === 'latest' ? newestCachedVersion(ctx.cacheDir) : null;
        if (fallback) {
            return screenTime(fallback, readCache(ctx.cacheDir, 'screentime-' + fallback + '.js'), 'cache', why + '; using the cached ' + fallback);
        }
        return fromBundled(why);
    });
}

// ---- custom modules ------------------------------------------------------------

// Returns the URL as it will be stored, or throws a 400.
function validateUrl(url) {
    url = typeof url === 'string' ? url.trim() : '';
    if (!url || url.length > 500 || /\s/.test(url)) throw httpError(400, 'Enter the full address of a .js file');
    var okScheme = /^https:\/\/[^\/?#]+/i.test(url) || (process.env.TBOX_ALLOW_HTTP_MODULES && /^http:\/\/[^\/?#]+/i.test(url));
    if (!okScheme) throw httpError(400, 'The address must start with https://');
    return url;
}

function customId(url) {
    return 'm' + crypto.createHash('sha1').update(url).digest('hex').slice(0, 10);
}

// "script.js · example.com", for lists.
function displayName(url) {
    var m = /^https?:\/\/([^\/?#]+)([^?#]*)/i.exec(url) || [];
    var file = (m[2] || '').split('/').filter(Boolean).pop() || 'script';
    return file + ' · ' + (m[1] || url);
}

// Downloads a custom module and keeps it for offline launches.
function fetchCustom(url, ctx) {
    return fetchLite.download(url, { timeoutMs: 15000, maxBytes: MAX_CUSTOM_BYTES, strictTls: true }, ctx.log).then(function (buf) {
        var code = buf.toString('utf8');
        if (!code.trim()) throw new Error('the file is empty');
        if (/^\s*<(!doctype|html|head|body)\b/i.test(code)) throw new Error('that address returns a web page, not a script');
        writeCache(ctx.cacheDir, 'custom-' + customId(url) + '.js', code);
        return code;
    });
}

function forgetCustom(cacheDir, id) {
    var f = cacheFile(cacheDir, 'custom-' + id + '.js');
    try { if (f && fs.existsSync(f)) fs.unlinkSync(f); } catch (e) { /* stale cache file is harmless */ }
}

function resolveCustom(entry, ctx) {
    var name = displayName(entry.url);
    return fetchCustom(entry.url, ctx).then(function (code) {
        return { id: entry.id, label: name, code: code, warning: null };
    }, function (err) {
        var saved = readCache(ctx.cacheDir, 'custom-' + entry.id + '.js');
        var why = 'Could not download ' + name + ' (' + err.message + ')';
        if (saved) return { id: entry.id, label: name, code: saved, warning: why + '; using the saved copy' };
        return { id: entry.id, label: name, code: null, warning: why + '; skipped' };
    }).catch(function (err) {
        // The saved copy could not be read either.
        return { id: entry.id, label: name, code: null, warning: 'Could not load ' + name + ' (' + err.message + '); skipped' };
    });
}

// settings: { screentime: {...}, custom: [{ id, url, enabled }] }
// ctx: { bundledDir, cacheDir, log }
// Resolves the modules in injection order: [{ id, label, code | null, warning }].
function resolveModules(settings, ctx) {
    settings = settings || {};
    var jobs = [resolveScreenTime(settings.screentime, ctx)];
    var custom = settings.custom || [];
    for (var i = 0; i < custom.length; i++) {
        if (custom[i].enabled) jobs.push(resolveCustom(custom[i], ctx));
    }
    return Promise.all(jobs).then(function (results) { return results.filter(Boolean); });
}

module.exports = {
    REPO: REPO,
    MAX_CUSTOM: MAX_CUSTOM,
    readBundled: readBundled,
    listVersions: listVersions,
    resolveScreenTime: resolveScreenTime,
    resolveModules: resolveModules,
    validateUrl: validateUrl,
    customId: customId,
    displayName: displayName,
    fetchCustom: fetchCustom,
    forgetCustom: forgetCustom
};
