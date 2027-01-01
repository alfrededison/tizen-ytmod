'use strict';

// Builds a built-in module (modules/<id>) into one injectable script: the
// shared files and its own, in dependency order, inside one function. The
// files are plain ES5 with no imports, so there is nothing to bundle or
// transpile; the result is only checked to parse as ES5, like the services.

const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

// In injection order, the same as in service/lib/modules.js.
const MODULES = {
    screentime: { name: 'Screen Time', files: ['core.js', 'i18n.js', 'main.js'] },
    'math-tube': { name: 'Math Tube', files: ['core.js', 'i18n.js', 'figure.js', 'main.js'] }
};
const SHARED = ['base.js', 'i18n.js', 'yt.js', 'ui.js', 'shell.js'];

function buildModule(root, id) {
    if (!MODULES[id]) throw new Error(`No module "${id}" (there is: ${Object.keys(MODULES).join(', ')})`);
    const { name, files: own } = MODULES[id];
    const dir = path.join(root, 'modules', id);
    const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const files = SHARED.map((f) => ['shared/' + f, path.join(root, 'modules', 'shared', f)])
        .concat(own.map((f) => [f, path.join(dir, 'src', f)]));
    const parts = files.map(([label, file]) => `// ---- ${label}\n` + fs.readFileSync(file, 'utf8').trim());
    const code = `/*! ${name} ${version} | tizen-ytmod | GPL-3.0-only */\n` +
        `(function () {\nvar __ST = { VERSION: ${JSON.stringify(version)} };\n${parts.join('\n')}\n})();\n`;
    try {
        acorn.parse(code, { ecmaVersion: 5, sourceType: 'script' });
    } catch (e) {
        throw new Error(name + ' is not valid ES5 (' + e.message + '):\n' + code.slice(Math.max(0, e.pos - 120), e.pos + 120));
    }
    return { id, name, code, version };
}

module.exports = { buildModule, MODULES };
