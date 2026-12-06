'use strict';
// Zips src/ into dist/super-chat-manager-<version>.zip for the Chrome Web Store (needs the `zip` CLI).
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'src', 'manifest.json'), 'utf8'));
const dist = path.join(root, 'dist');
fs.mkdirSync(dist, { recursive: true });
const out = path.join(dist, `super-chat-manager-${version}.zip`);
fs.rmSync(out, { force: true });
execFileSync('zip', ['-r', '-q', out, '.'], { cwd: path.join(root, 'src') });
console.log('wrote', path.relative(root, out));
