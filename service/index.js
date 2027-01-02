'use strict';

// Entry point of the YouTube mod's Tizen web service. The UI starts it; it
// relaunches the UI in debug mode, opens YouTube TV over DevTools and injects
// the userscript.

var path = require('path');
var tv = require('./lib/tv');
var storeLib = require('./lib/store');
var modstate = require('./lib/modstate');
var createInjector = require('./lib/injector').createInjector;
var createServer = require('./lib/server').createServer;

var PORT = Number(process.env.TBOX_PORT) || 8094;
var instance = null;

// The bundle runs from <app>/service/dist; the userscript is in <app>/userscript.
function bundledDir() {
    return process.env.TBOX_USERSCRIPT_DIR || path.resolve(__dirname, '..', '..', 'userscript');
}

// Tests and recordings run the built-in modules' clock fast (TBOX_ST_CLOCK_SCALE=60
// turns a 15-minute session into 15 seconds); never set on a TV.
function moduleClock() {
    var scale = Number(process.env.TBOX_ST_CLOCK_SCALE);
    if (!(scale > 0)) return null;
    return { scale: scale, base: Number(process.env.TBOX_ST_CLOCK_BASE) || 0 };
}

function start() {
    if (instance) return;
    var store = storeLib.createStore(storeLib.findDataDir(tv.packageId()));
    var modStates = modstate.createModStates(store.dataDir);
    var parentPin = modstate.createParentPin(modStates, store.dataDir);
    var launcherKey = modstate.createLauncherKey(store.dataDir, parentPin);
    var injector = createInjector({ tv: tv, store: store, modStates: modStates, parentPin: parentPin, bundledDir: bundledDir(), moduleClock: moduleClock() });
    instance = createServer({ port: PORT, injector: injector, store: store, parentPin: parentPin, launcherKey: launcherKey, tv: tv, bundledDir: bundledDir() });
    instance.listen('127.0.0.1');
    injector.log(store.dataDir ? 'Settings folder: ' + store.dataDir : 'No writable data folder; settings will not persist');
}

process.on('uncaughtException', function (err) {
    console.error('[ytmod] uncaught: ' + (err && err.stack || err));
});

start();

module.exports.onStart = function () { start(); };
module.exports.onRequest = function () { start(); };
module.exports.onStop = function () { };
module.exports.onExit = function () { };
