# SuperChat Manager

MV3 Chrome extension, published on the Chrome Web Store (item
`omhgbnllffmfglhehphgljlojolbfchk`). This repo is the canonical source for
the store build; the extension root is `code/` and is loaded unpacked.
There is no build step.

- `code/manifest.json` version must match `package.json` and must be
  higher than the published store version before any store upload.
- `code/content.js` is a plain script (no imports); it carries its own
  copies of the money parse/format helpers. Keep them in sync with
  `code/shared/constants.js`, which the module pages import.
- Run `npm test` before committing. Tests check manifest integrity and
  the shared money helpers.
- Chat data is untrusted: escape it (`escapeHtml`/`escapeAttr`) before
  any `innerHTML`, or use `textContent`.
- No network calls, analytics or external servers. Everything is stored
  locally in `chrome.storage`.
- YouTube DOM selectors live only in `code/content.js`.
- Package store uploads with `package-extension.ps1` (zips `code/`).
