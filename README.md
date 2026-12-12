# Waveline

In-browser audio editor for Persian (Farsi) recordings. Load an audio file, transcribe it with Groq Whisper, then cut segments or any selected range and save the edited audio as WAV. Transcripts export as SRT or TXT.

Everything runs in the browser. Transcription calls Groq directly with the user's own API key, which is stored in that browser's localStorage.

## Status and next steps

**Update 2026-12-12:** Settings now also choose the Whisper model (large v3 or the faster turbo) and the spoken language (Persian by default, English, or auto-detect), and a **Test** button checks the Groq key and model. All are stored in the browser only. 34 tests pass; the build passes. Ship report: [SHIP_REPORT.md](SHIP_REPORT.md).

**Status (2026-12-08):** Live in production; the latest deploy is not yet checked. Vercel builds production from `main` (GitHub `Mosijabb/waveline`), and `main` with the 2026-12-07 audit fixes was pushed that day. No check of that deploy is on record, and a real Groq call has never been tested. The app works for its purpose. The main debt is the deprecated Create React App toolchain: `npm audit` reports 78 issues, all in build-time packages.

**Next steps**, in order:
1. (owner) Check github.com/settings/security-log for activity you don't recognise between 2026-07-28 and 2026-12-07. A GitHub token leaked in this repo during that period. It has been revoked and the history rewritten. If you ever added the leaked SSH key's public half to a server's `authorized_keys`, remove it there.
2. (owner) Optional: ask GitHub Support to purge cached views and dangling commits for `Mosijabb/waveline`. Old commits can still be fetched by ID.
3. (owner) Open the production site. Transcribe a short clip, then check the browser console for CSP violations (fonts, the call to `api.groq.com`).
4. (owner) In Vercel, set `GROQ_API_KEY` only if you need the server proxy. Leave `TRANSCRIBE_ACCESS_TOKEN` unset unless you wire the proxy up on purpose (see *Environment variables* below).
5. Migrate from Create React App to Vite (AUDIT_REPORT.md, plan item 2). That clears the 78 audit findings.
6. Long files: move decoding and encoding into a Web Worker, add a size limit, and chunk audio for Groq's ~25 MB upload cap (plan items 3–4).
7. Decide whether to delete `api/transcribe.js` or turn it into a "no key needed" mode with real auth and rate limits (plan item 5).

Details: [AUDIT_REPORT.md](AUDIT_REPORT.md)

## Run

Full setup from a fresh clone, including services and deploy: [SETUP.md](SETUP.md)

Needs Node.js and npm. No version is pinned; the tests and the build pass on Node 24.

```bash
npm install
npm start            # dev server on http://localhost:3000 (set PORT=5100 to pick a port)
CI=true npm test -- --watchAll=false   # 3 suites, 32 tests
npm run build        # production build in build/
```

On first start the app opens Settings and asks for a Groq API key. The key is kept in that browser's localStorage only. Without a key you can still load, cut and save audio. You just can't transcribe.

### Environment variables

The UI needs none. These two are read only by the optional `api/transcribe.js` proxy, and only on Vercel. `npm start` does not serve `api/`.

| Name | Where | What |
|---|---|---|
| `TRANSCRIBE_ACCESS_TOKEN` | Vercel | Turns the proxy on. If it is unset, `/api/transcribe` returns 404. Callers must send it as `Authorization: Bearer …`. |
| `GROQ_API_KEY` | Vercel | The server's Groq key that the proxy uses. |

The proxy's tests (`src/__tests__/transcribe.test.js`) run as part of `npm test` and need neither variable.

## Layout

- `src/App.js`: the whole UI (one component).
- `src/lib/audio.js`: pure audio and time helpers (peaks, splice with crossfade, WAV encoding, silence snapping, Whisper parsing), with unit tests.
- `api/transcribe.js`: optional Vercel function that proxies to Groq using the server's `GROQ_API_KEY`. The UI does not use it. It stays disabled (404) unless `TRANSCRIBE_ACCESS_TOKEN` is set, and callers must send that token as a Bearer header.
- `vercel.json`: security headers (CSP) and caching.
- `_archive/`: unused files kept for reference.

## Keyboard

Space play/pause · ←/→ seek 5 s (Shift: 10 s) · drag on the waveform to select · Del/Backspace cut · Ctrl/Cmd+Z undo · +/- or Ctrl+wheel zoom · Shift+Alt+←/→ nudge selection end · Esc clear selection.

Built with Create React App, which is deprecated. See AUDIT_REPORT.md for the migration plan.
