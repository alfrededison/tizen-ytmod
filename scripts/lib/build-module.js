'use strict';

// Builds the Screen Time module (modules/screentime) into one injectable
// script: its source files, in dependency order, inside one function. The
// files are plain ES5 with no imports, so there is nothing to bundle or
// transpile; the result is only checked to parse as ES5, like the services.

const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

const FILES = ['core.js', 'i18n.js', 'yt.js', 'ui.js', 'main.js'];

function buildModule(root) {
    const dir = path.join(root, 'modules', 'screentime');
    const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const parts = FILES.map((name) => `// ---- ${name}\n` + fs.readFileSync(path.join(dir, 'src', name), 'utf8').trim());
    const code = `/*! Screen Time ${version} | tizen-ytmod | GPL-3.0-only */\n` +
        `(function () {\nvar __ST = { VERSION: ${JSON.stringify(version)} };\n${parts.join('\n')}\n})();\n`;
    try {
        acorn.parse(code, { ecmaVersion: 5, sourceType: 'script' });
    } catch (e) {
        throw new Error('Screen Time is not valid ES5 (' + e.message + '):\n' + code.slice(Math.max(0, e.pos - 120), e.pos + 120));
    }
    return { code, version };
}

module.exports = { buildModule, FILES };
