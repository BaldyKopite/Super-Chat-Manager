'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const code = path.join(__dirname, '..', 'code');
const manifest = JSON.parse(fs.readFileSync(path.join(code, 'manifest.json'), 'utf8'));

const referenced = () => {
  const files = [
    manifest.background.service_worker,
    manifest.side_panel.default_path,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
  ];
  for (const cs of manifest.content_scripts) files.push(...cs.js);
  return files;
};

test('manifest is MV3 for the store build', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'SuperChat Manager');
  assert.deepEqual([...manifest.permissions].sort(), [
    'alarms', 'notifications', 'offscreen', 'scripting',
    'sidePanel', 'storage', 'tabs', 'unlimitedStorage',
  ]);
  assert.deepEqual(manifest.host_permissions, [
    'https://www.youtube.com/*', 'https://m.youtube.com/*',
  ]);
});

test('every file the manifest references exists', () => {
  for (const f of referenced()) assert.ok(fs.existsSync(path.join(code, f)), `missing ${f}`);
});

test('html pages only reference existing local scripts and styles', () => {
  for (const page of ['sidepanel.html', 'obs-source.html', 'offscreen.html']) {
    const html = fs.readFileSync(path.join(code, page), 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1])
      .filter((r) => !/^(https?:|data:|#)/.test(r));
    for (const r of refs) assert.ok(fs.existsSync(path.join(code, r)), `${page} missing ${r}`);
  }
});

test('manifest and package versions agree', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(manifest.version, pkg.version);
});
