# SuperChat Manager

A Chrome extension (Manifest V3) that tracks YouTube live Super Chats,
stickers, memberships and gifts in a live side panel, with donor stats,
stream recaps and an OBS overlay.

**[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/superchat-manager/omhgbnllffmfglhehphgljlojolbfchk)**

This repository is the canonical source for the store build. The extension
code lives in `code/`; its `manifest.json` version is the store version.

## Features

- Live event feed for Super Chats, Super Stickers, Super Thanks,
  memberships, gift purchases and gift redemptions, with unread filtering
  and mark-as-reviewed
- Per-currency revenue totals (currencies are never added together),
  supporter insights and an all-time leaderboard
- Stream recap graphic generation, ready to save and share
- OBS broadcast overlay with customizable chroma key backgrounds
- Optional audio and desktop alerts with volume and minimum-amount
  thresholds
- Session history with CSV/JSON export

Everything stays on your device. There is no server, no analytics and no
network access; records and settings are stored locally.

## Install (development)

1. Clone this repo.
2. Open `chrome://extensions`, enable **Developer mode**.
3. Choose **Load unpacked** and select the `code/` folder.
4. Open a YouTube live stream, then click the extension icon to open the
   side panel.

## Develop

```bash
npm test   # unit tests (Node 18+, no dependencies)
```

```
code/
  manifest.json       # MV3 manifest; version matches the store listing
  background.js       # service worker: sessions, alerts, badge, injection
  content.js          # observes the live chat DOM (plain script, no imports)
  sidepanel.*         # side panel UI
  obs-source.*        # OBS overlay page
  recap.js            # stream recap graphic generation
  offscreen.*         # audio alert playback
  shared/constants.js # event types, settings, money parsing/formatting
store-assets/         # Chrome Web Store screenshots and promo tiles
test/                 # node:test suites
```

To package a store upload on Windows, run `package-extension.ps1`, which
zips `code/` into `superchat-manager-v<version>.zip`. Bump the version in
both `code/manifest.json` and `package.json` before uploading — the store
rejects versions that are not higher than the published one.

## Limitations

- YouTube can change its chat markup. Selectors live in `code/content.js`.
- Only events seen while the chat is open are recorded.
- Not affiliated with or endorsed by YouTube or Google.

## License

MIT
