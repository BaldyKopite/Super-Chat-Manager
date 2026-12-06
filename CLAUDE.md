# Super Chat Manager

MV3 Chrome extension. Source is in `src/` and is loaded unpacked; there is no build step.

- Put testable logic in `src/lib/core.js` (pure, UMD, no DOM or chrome.*). Add tests in `test/`.
- Run `npm test` before committing. Tests also check that every file in `manifest.json` exists.
- Content scripts cannot use ES modules, so shared code attaches to `globalThis` (`SCM`, `SCMStorage`).
- Never use `innerHTML` with chat data. It is untrusted; use `textContent`.
- Keep permissions minimal (`storage`, `activeTab`). Do not add host permissions or network calls.
- YouTube DOM selectors live only in `src/content.js`.
