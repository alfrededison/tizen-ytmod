#!/usr/bin/env node
'use strict';

// Builds the Screen Time module on its own, for a `screentime-v*` release:
//
//   npm run build:screentime     # -> dist/screentime.js
//
// `npm run build -- ytmod` builds the same file into the YT Mod package.

const fs = require('fs');
const path = require('path');
const { buildModule } = require('./lib/build-module');

const ROOT = path.resolve(__dirname, '..');

try {
    const { code, version } = buildModule(ROOT);
    const out = path.join(ROOT, 'dist', 'screentime.js');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, code);
    console.log(`Screen Time ${version} -> ${path.relative(ROOT, out)} (${(code.length / 1024).toFixed(0)} KB, ES5 ok)`);
} catch (err) {
    console.error(err.message);
    process.exit(1);
}
