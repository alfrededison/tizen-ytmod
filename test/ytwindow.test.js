'use strict';

// ui/ytwindow.js with a made-up window: what happens to the modules' states when
// the service answers late or not at all. The rest of it runs in a real browser,
// in window-chromium.test.js.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const CODE = fs.readFileSync(path.join(__dirname, '../ui/ytwindow.js'), 'utf8');

// Opens a window for the modules `ids`. Resolves { sent, save(id, state) }:
// sent: [{ id, state, retry }], in order; save: what the module does on a change.
function open(t, ids) {
    const sent = [];
    const dirty = {};
    const win = { addEventListener() { }, focus() { }, close() { }, history: { replaceState() { } } };
    win.eval = () => { };
    const context = vm.createContext({
        Date, JSON, setInterval, clearInterval, setTimeout,
        XMLHttpRequest: function () {
            this.open = () => { };
            this.send = () => { this.status = 200; this.responseText = '<html><head></head></html>'; this.onload(); };
        }
    });
    context.window = context;
    context.document = {
        hidden: false, addEventListener() { }, removeEventListener() { },
        body: { addEventListener(type, fn) { this.fn = fn; }, removeEventListener() { }, click() { this.fn(); } }
    };
    context.open = () => win;
    win.document = { open() { }, write() { context.__ytmodBoot(win); }, close() { } };
    vm.runInContext(CODE, context);
    const job = {
        token: 't', url: 'https://yt.example/tv', toast: '',
        scripts: ids.map((id) => ({ id, key: 'key_' + id, code: '', hostName: 'host_' + id, host: {}, api: 'api_' + id }))
    };
    for (const id of ids) win['api_' + id] = { takeDirty() { const d = dirty[id]; delete dirty[id]; return d === undefined ? null : d; } };
    const running = context.YtWindow.start(job, {
        opened() { }, result() { }, closed() { }, failed(message) { throw new Error(message); },
        state: (id, json, retry) => sent.push({ id, state: json, retry })
    });
    t.after(() => running.stop());
    return {
        sent, job,
        save(id, state) { if (state !== undefined) dirty[id] = JSON.stringify(state); win['host_' + id].onSave(); }
    };
}

const states = (list) => list.map((s) => [s.id, s.state]);

test('a state that did not arrive is sent again, but never over a newer one', (t) => {
    const w = open(t, ['a']);
    w.save('a', { n: 1 });
    w.save('a', { n: 2 });
    assert.deepStrictEqual(states(w.sent), [['a', '{"n":1}'], ['a', '{"n":2}']]);
    // The first runs into its timeout only now, after the second has arrived.
    w.sent[0].retry();
    w.save('a');
    assert.strictEqual(w.sent.length, 2);

    w.sent[1].retry();
    w.save('a');
    assert.deepStrictEqual(states(w.sent.slice(2)), [['a', '{"n":2}']]);
    w.save('a');
    assert.strictEqual(w.sent.length, 3, 'once');
});

test('each module has its own state, seed and retries', (t) => {
    const w = open(t, ['a', 'b']);
    w.save('a', { n: 1 });
    w.save('b', { n: 2 });
    w.sent[0].retry();
    w.save('b', { n: 3 });
    assert.deepStrictEqual(states(w.sent), [['a', '{"n":1}'], ['b', '{"n":2}'], ['a', '{"n":1}'], ['b', '{"n":3}']]);
    assert.strictEqual(JSON.stringify(w.job.scripts.map((s) => s.host.seed)), '[{"n":1},{"n":3}]', 'the next page starts from the latest');
});
