#!/usr/bin/env node
'use strict';

// Builds one built-in module on its own, for a `screentime-v*` or
// `math-tube-v*` release:
//
//   npm run build:screentime     # -> dist/screentime.js
//   npm run build:math-tube      # -> dist/math-tube.js
//
// `npm run build` builds the same files into the YT Mod package.

const fs = require('fs');
const path = require('path');
const { buildModule } = require('./lib/build-module');

const ROOT = path.resolve(__dirname, '..');

try {
    const { id, name, code, version } = buildModule(ROOT, process.argv[2]);
    const out = path.join(ROOT, 'dist', id + '.js');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, code);
    console.log(`${name} ${version} -> ${path.relative(ROOT, out)} (${(code.length / 1024).toFixed(0)} KB, ES5 ok)`);
} catch (err) {
    console.error(err.message);
    process.exit(1);
}
