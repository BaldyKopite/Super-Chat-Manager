# Super Chat Manager

A Chrome extension (Manifest V3) that records the Super Chats and Super Stickers
from a YouTube live chat, then lets you search, filter, total and export them.

Everything stays on your device. There is no server, no analytics and no network
access. The only permissions are `storage` and `activeTab`.

## Features

- Captures Super Chats and Super Stickers live, including popout chat
- Capture-status line in the popup: whether this stream's chat is being
  watched right now, and how many were captured this session
- De-duplicates, waits for late-loading author/message text before saving,
  and fills in any fields that were missing on first sight
- Per-currency totals (currencies are never added together), plus top supporters
- Filter by minimum amount, currency, type, or name/message text; sort by time, amount or name
- Export the filtered view to CSV (spreadsheet-injection safe) or JSON
- Keeps up to 5,000 entries per stream; delete a stream's data any time
- Warns in the popup when local storage is over 80% full

## Install (development)

1. Clone this repo.
2. Open `chrome://extensions`, enable **Developer mode**.
3. Choose **Load unpacked** and select the `src/` folder.
4. Open a YouTube live stream with chat visible, then click the extension icon.

## Develop

```bash
npm test        # unit tests (Node 18+, no dependencies)
npm run icons   # regenerate src/icons/*.png
npm run pack    # build dist/super-chat-manager-<version>.zip (needs `zip`)
```

```
src/
  manifest.json
  content.js        # observes the live chat DOM and records entries
  lib/core.js       # pure logic: parsing, filtering, totals, CSV/JSON (unit tested)
  lib/storage.js    # chrome.storage.local wrapper
  popup/            # popup UI
test/               # node:test suites
```

## Limitations

- YouTube can change its chat markup. Selectors live in `src/content.js`.
  If capture stops, the popup status line is the first place to check.
- Only Super Chats seen while the chat is open are recorded. Replays are not back-filled.
- Timestamps are when an entry was captured, not when it was sent.
- A bare `$` is treated as USD, since YouTube shows the same symbol for several dollar currencies in some locales.
- Not affiliated with or endorsed by YouTube or Google.

## License

MIT
