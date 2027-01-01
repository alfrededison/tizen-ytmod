'use strict';

// The built-in modules' hooks into YouTube TV (modules/shared/yt.js), against
// stand-ins for the page: the Settings entry must appear with and without
// TizenTube, in either load order, and its command must reach us even though
// TizenTube's resolveCommand wrapper claims every customAction.

const test = require('node:test');
const assert = require('node:assert');
const { yt } = require('../modules/shared/yt.js');

const ID = 'screentime';
const CATEGORY_ID = yt.categoryOf(ID);
const COMMAND_KEY = yt.commandOf(ID);
const LABELS = { title: 'Screen Time', summary: 'Viewing limits' };

const category = (id) => ({ settingCategoryCollectionRenderer: { categoryId: id, items: [] } });

function settingsResponse() {
    return { title: { runs: [{ text: 'Settings' }] }, items: [category('ACCOUNT'), category('PLAYBACK')] };
}

const ids = (parsed) => parsed.items.map((i) => i.settingCategoryCollectionRenderer.categoryId);

function fakeWindow(yttv = {}) {
    return { JSON: { parse: JSON.parse, stringify: JSON.stringify }, _yttv: yttv };
}

// What TizenTube does to the page, reduced to the parts that matter here.
function installTizenTubeLike(win, calls = []) {
    const parse = win.JSON.parse;
    win.JSON.parse = function () {
        const e = parse.apply(this, arguments);
        if (e && e.title && e.title.runs && e.items) e.items.unshift(category('tizentube_category'));
        return e;
    };
    for (const key of Object.keys(win._yttv)) {
        const inst = win._yttv[key].instance;
        if (!inst) continue;
        const resolve = inst.resolveCommand;
        inst.resolveCommand = function (cmd) {
            if (cmd.customAction) { calls.push(cmd.customAction.action); return true; }
            return resolve.apply(this, arguments);
        };
    }
}

test('the entry is added to the settings response only, once', () => {
    const s = settingsResponse();
    assert.strictEqual(yt.addToSettings(s, ID, LABELS), true);
    assert.deepStrictEqual(ids(s), [CATEGORY_ID, 'ACCOUNT', 'PLAYBACK']);
    const entry = s.items[0].settingCategoryCollectionRenderer.items[0].settingActionRenderer;
    assert.strictEqual(entry.title.runs[0].text, 'Screen Time');
    assert.ok(entry.serviceEndpoint[COMMAND_KEY]);
    assert.strictEqual(entry.serviceEndpoint.customAction, undefined);
    assert.strictEqual(yt.addToSettings(s, ID, LABELS), false);
    assert.strictEqual(s.items.length, 3);

    for (const other of [null, 5, 'x', [], {}, { items: [] }, { title: { runs: [] }, items: [{ gridRenderer: {} }] },
        { title: { runs: [] }, items: 'no' }, { title: { simpleText: 'x' }, items: [category('A')] }]) {
        const before = JSON.stringify(other);
        assert.strictEqual(yt.addToSettings(other, ID, LABELS), false);
        assert.strictEqual(JSON.stringify(other), before);
    }
});

test('JSON.parse is wrapped: with TizenTube, in either load order, both entries are there', () => {
    const text = JSON.stringify(settingsResponse());
    const opts = { id: ID, labels: () => LABELS, onOpen() { } };

    const alone = fakeWindow();
    yt.installSettingsEntry(alone, opts);
    assert.deepStrictEqual(ids(alone.JSON.parse(text)), [CATEGORY_ID, 'ACCOUNT', 'PLAYBACK']);
    assert.deepStrictEqual(alone.JSON.parse('{"a":[1,2]}'), { a: [1, 2] });
    assert.throws(() => alone.JSON.parse('{nope'), SyntaxError);

    const oursFirst = fakeWindow();
    yt.installSettingsEntry(oursFirst, opts);
    installTizenTubeLike(oursFirst);
    assert.deepStrictEqual(ids(oursFirst.JSON.parse(text)), ['tizentube_category', CATEGORY_ID, 'ACCOUNT', 'PLAYBACK']);

    const theirsFirst = fakeWindow();
    installTizenTubeLike(theirsFirst);
    yt.installSettingsEntry(theirsFirst, opts);
    assert.deepStrictEqual(ids(theirsFirst.JSON.parse(text)), ['tizentube_category', CATEGORY_ID, 'ACCOUNT', 'PLAYBACK']);
});

test('the entry\'s command opens the settings and nothing else is intercepted', () => {
    const seen = [];
    let opened = 0;
    const win = fakeWindow({
        app: { instance: { resolveCommand(cmd) { seen.push(cmd); return 'original'; } } },
        other: { notAnInstance: true },
        empty: null
    });
    const entry = yt.installSettingsEntry(win, { id: ID, labels: () => LABELS, onOpen() { opened++; } });
    assert.strictEqual(entry.commands, 1);

    const resolve = (cmd) => win._yttv.app.instance.resolveCommand(cmd);
    assert.strictEqual(resolve({ [COMMAND_KEY]: { action: 'OPEN' } }), true);
    assert.strictEqual(opened, 1);
    assert.strictEqual(resolve({ browseEndpoint: {} }), 'original');
    assert.strictEqual(seen.length, 1);

    // Looking again does not wrap a second time.
    entry.patch();
    entry.patch();
    resolve({ [COMMAND_KEY]: {} });
    assert.strictEqual(opened, 2);
    assert.strictEqual(entry.commands, 1);
});

test('two modules on one page each have their entry, in the order they came, and their own command', () => {
    const opened = [];
    const win = fakeWindow({ app: { instance: { resolveCommand: () => 'original' } } });
    for (const id of ['screentime', 'mathtube']) yt.installSettingsEntry(win, { id, labels: () => LABELS, onOpen: () => opened.push(id) });
    installTizenTubeLike(win);
    assert.deepStrictEqual(ids(win.JSON.parse(JSON.stringify(settingsResponse()))),
        ['tizentube_category', yt.categoryOf('screentime'), yt.categoryOf('mathtube'), 'ACCOUNT', 'PLAYBACK']);
    for (const id of ['mathtube', 'screentime']) assert.strictEqual(win._yttv.app.instance.resolveCommand({ [yt.commandOf(id)]: {} }), true);
    assert.deepStrictEqual(opened, ['mathtube', 'screentime']);
});

test('the command still reaches us behind TizenTube\'s wrapper, and a resolver that appears later is patched', () => {
    let opened = 0;
    const claimed = [];
    const win = fakeWindow();
    const entry = yt.installSettingsEntry(win, { id: ID, labels: () => LABELS, onOpen() { opened++; } });
    assert.strictEqual(entry.commands, 0);

    // YouTube creates its resolver and a JSON reference of its own after we loaded.
    const nativeParse = JSON.parse;
    win._yttv.app = { instance: { resolveCommand() { return 'original'; } }, JSON: { parse: nativeParse } };
    entry.patch();
    assert.strictEqual(entry.commands, 1);
    assert.strictEqual(win._yttv.app.JSON.parse, win.JSON.parse, 'YouTube\'s own JSON reference parses through us too');

    installTizenTubeLike(win, claimed);
    const resolve = (cmd) => win._yttv.app.instance.resolveCommand(cmd);
    assert.strictEqual(resolve({ [COMMAND_KEY]: {} }), true);
    assert.strictEqual(opened, 1);
    assert.strictEqual(resolve({ customAction: { action: 'TT_SETTINGS_SHOW' } }), true);
    assert.deepStrictEqual(claimed, ['TT_SETTINGS_SHOW']);
    assert.strictEqual(opened, 1);
});

test('videoInfo describes the playing video, or says there is none', () => {
    const page = (video, hash = '#/watch?v=abc-123_X') => ({
        location: { hash, search: '' },
        document: { getElementsByTagName: () => (video ? [video] : []) }
    });
    assert.strictEqual(yt.videoInfo(page(null)), null);
    assert.strictEqual(yt.videoInfo(page({ readyState: 0, currentSrc: 'blob:x' })), null);
    assert.strictEqual(yt.videoInfo(page({ readyState: 4 })), null, 'a <video> with no source is not a video yet');

    const v = { readyState: 4, currentSrc: 'blob:x', paused: false, ended: false, duration: 600, currentTime: 480, playbackRate: 2 };
    assert.deepStrictEqual(yt.videoInfo(page(v)), { id: 'abc-123_X', playing: true, ended: false, leftSec: 60 });
    assert.strictEqual(yt.videoInfo(page(Object.assign({}, v, { paused: true }))).playing, false);
    assert.strictEqual(yt.videoInfo(page(Object.assign({}, v, { duration: NaN }))).leftSec, Infinity);
    assert.strictEqual(yt.videoInfo(page(v, '#/browse')).id, 'blob:x');
});
