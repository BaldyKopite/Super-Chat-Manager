'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = path.join(__dirname, '..', 'src');
const manifest = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));

const referenced = () => {
  const files = [manifest.action.default_popup, ...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon)];
  for (const cs of manifest.content_scripts) files.push(...cs.js);
  return files;
};

test('manifest is MV3 and requests minimal permissions', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual([...manifest.permissions].sort(), ['activeTab', 'storage']);
  assert.equal(manifest.host_permissions, undefined);
});

test('every file the manifest references exists', () => {
  for (const f of referenced()) assert.ok(fs.existsSync(path.join(src, f)), `missing ${f}`);
});

test('popup html only references existing local scripts and styles', () => {
  const dir = path.join(src, 'popup');
  const html = fs.readFileSync(path.join(dir, 'popup.html'), 'utf8');
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(refs.length >= 3);
  for (const r of refs) assert.ok(fs.existsSync(path.join(dir, r)), `missing ${r}`);
});

test('manifest and package versions agree', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(manifest.version, pkg.version);
});
