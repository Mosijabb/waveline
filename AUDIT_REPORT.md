# Waveline audit, 2026-12-07

Branch: `audit/2026-12-07`, merged into local `main`; the branch is pushed. Production `main` was only history-cleaned. The original HEAD is recorded in `~/projects-backups/2026-12-07-pass4/waveline.HEAD`.

## What the app is

Waveline is an in-browser editor for Persian (Farsi) audio. You load a file, transcribe it with Groq Whisper (`whisper-large-v3`, `language=fa`), then cut segments or selected ranges. The edited audio downloads as a 16-bit WAV with 8 ms crossfades at each cut, and the transcript exports as SRT or TXT. The app flags segments that contain "غلط" ("mistake") so a speaker can mark retakes while recording.

- **Stack:** React 19 on Create React App 5 (react-scripts 5.0.1, which is deprecated), lucide-react, the Web Audio API, and canvas. It deploys to Vercel as a static site plus one Node serverless function, `api/transcribe.js`.
- **Transcription:** the browser calls `api.groq.com` directly with the user's own key from localStorage (bring your own key). The serverless function is unused.
- **How to run:** `npm install`, `npm start`, `CI=true npm test -- --watchAll=false`, `npm run build`.

## Findings

| # | Severity | Area | Finding | Status |
|---|---|---|---|---|
| 1 | Critical | Security | An OpenSSH private key pair (files named `ghp_…`) was committed to the public GitHub repo in July. It is still in git history. | Untracked earlier. **Open:** rotate the key and rewrite history |
| 2 | High | Security / cost | `api/transcribe.js` was an open, unauthenticated proxy. Anyone could POST and spend the owner's `GROQ_API_KEY`. It had no input validation (a missing body crashed it), no size cap and no timeout, and it returned upstream error text to callers. | Fixed: off (404) unless `TRANSCRIBE_ACCESS_TOKEN` is set, Bearer token required, base64, size (3 MB) and MIME checks, 55 s timeout, generic errors |
| 3 | Medium | Privacy | `Test.m4a` (a sample recording) was committed to the public repo. | Untracked and moved to `_archive/`. Still in history |
| 4 | Medium | Bug | Undo after two overlapping cuts did nothing. The merged range no longer matched the stored range, but the toast still said "Undone". | Fixed |
| 5 | Medium | Bug | Loading a new file while the previous one was decoding or transcribing could apply the old file's waveform or transcript to the new file. | Fixed (load-id guard) |
| 6 | Medium | Bug | SRT/TXT exports used original timestamps even when cuts existed, so they did not match the saved edited audio. | Fixed (times mapped onto the edited timeline; file names get an `_edited` suffix) |
| 7 | Medium | Bug | Ctrl+wheel zoom also zoomed the browser page, because React's wheel listener is passive and `preventDefault` was ignored. | Fixed (native non-passive listener) |
| 8 | Medium | Perf / memory | The whole file is decoded into memory as float PCM, roughly 23 MB per stereo minute at 48 kHz. Long files can crash the tab. Peaks, splice and encode run on the main thread. | Partly fixed: large-file warning, Int16Array WAV encode, blob URLs revoked. **Open:** Web Worker / streaming |
| 9 | Low | Bug | Dropping a file on the empty drop zone loaded it twice. Choosing the same file again did nothing. | Fixed |
| 10 | Low | Bug | The Remove button left audio playing and kept stale state. | Fixed (full reset; asks before discarding unsaved cuts) |
| 11 | Low | Bug | Keyboard: Shift+Alt+Arrow nudged and also seeked 10 s. There was no Backspace cut on Mac. Handlers used stale closures. Bare +/- hijacked Ctrl +/-. | Fixed |
| 12 | Low | Bug | Formatters could print `0:60.0`, `1m 60s` and SRT `,1000`. Peaks were all zero for very short files and used only the left channel. | Fixed, with tests |
| 13 | Low | Bug | A response with no `text` crashed transcription. 401/413/429 errors showed raw messages. | Fixed |
| 14 | Low | Bug | `<audio src="">` caused a React warning and could re-request the page. | Fixed |
| 15 | Low | Security | `vercel.json` had no security headers. | Fixed: CSP, nosniff, X-Frame-Options, Referrer-Policy, Permissions-Policy, immutable cache for `/static` |
| 16 | Low | Security | The Groq key lives in localStorage (bring your own key), so any XSS could read it. There is currently no XSS sink (no `dangerouslySetInnerHTML`). | Accepted. CSP added. Key is trimmed and can be cleared |
| 17 | Low | UX / a11y | Icon buttons had no accessible names. Toasts were not announced. The drop zone and transcript items could not be used from the keyboard. Canvases were blurry on HiDPI screens. | Fixed |
| 18 | Low | Build health | CRA is deprecated. `npm audit` reports 78 issues (4 critical, 28 high, 42 moderate, 4 low), all in the react-scripts build toolchain, none in runtime code. | **Open:** migrate to Vite (plan below) |
| 19 | Low | Dead files | Root `sw.js` and `manifest.json` (from an earlier app, "Zahine Edit") were never served or registered. `logo.svg`, `App.css`, the boilerplate README and the boilerplate failing test were leftovers. | Fixed: moved to `_archive/`, README rewritten, test replaced |
| 20 | Info | Product | Deleting a segment cuts from its start to the next segment's start + 200 ms. That trims the first 200 ms of the next segment's speech. Git history shows this was chosen deliberately to work around late Whisper timestamps. | Kept, now a named constant (`NEXT_SEG_PAD`). Revisit |
| 21 | Info | UX | `public/index.html` sets `dir="rtl"` for the whole page while the UI labels are English. The layout is mirrored. | Open (design choice) |

## What I changed (commits on `audit/2026-12-07`)

1. `Move unused files into _archive and stop tracking sample audio`
2. `Lock down api/transcribe: fail closed, auth, input validation, size cap` (with 10 tests)
3. `Fix editor bugs and extract audio logic into src/lib/audio.js` (with 19 unit tests)
4. `Replace boilerplate CRA test with real smoke tests` (3 tests)
5. `Add security headers (CSP, nosniff, frame-ancestors) and static caching`
6. `Add audit report and real README`

## Verification

| Command | Result |
|---|---|
| `CI=true npm test -- --watchAll=false` (before) | 1 suite, 1 test: **1 failed** (boilerplate test plus missing ResizeObserver) |
| `CI=true npm test -- --watchAll=false` (after) | **3 suites, 32 tests, 32 passed**, no console errors |
| `npm run build` (before and after) | Compiled successfully. main.js 75.5 kB → 77.0 kB gzip |
| `npx eslint src/App.js src/lib/audio.js api/transcribe.js` | 0 problems |
| Headless Chromium E2E (Playwright) against `build/` on 127.0.0.1:5150, then on :5151 with the `vercel.json` headers incl. CSP | Pass. Upload `Test.m4a` (9 s) → drag-select → Backspace cut (1.0 s) → Ctrl+Z → two overlapping cuts (1.6 s) → Ctrl+Z restores 1.0 s → Ctrl+wheel → Save gives a valid RIFF WAV (48 kHz mono, 8.05 s) → Remove. 0 console errors or warnings |

Not verified: a real Groq transcription (paid external API, not called), and a deploy on Vercel.

## Next-step plan

1. **Security cleanup:** rotate the SSH key, rewrite history, and decide on repo visibility (see the to-dos).
2. **Vite migration** (about 1–2 h). Move `public/index.html` to the root and drop `%PUBLIC_URL%`. Add `vite.config.js` with `@vitejs/plugin-react` and `build.outDir: 'build'`, so Vercel's output directory does not change, or set Framework=Vite in Vercel. Replace Jest with Vitest and jsdom (the tests are plain Jest API). Remove react-scripts. This clears all 78 audit findings. It was not done here because it changes the Vercel build setup, and that can only be verified by a deploy.
3. **Large files:** move decode-peak computation, splicing and WAV encoding into a Web Worker. Consider decoding to mono 16 kHz for analysis while keeping the original for export. Add a hard limit (for example 60 min) with a clear message.
4. **Transcription for long files:** Groq caps uploads at about 25 MB. Chunk long audio (for example 10-minute slices re-encoded to 16 kHz mono) and merge the segments.
5. **Decide what `api/transcribe.js` is for.** Either delete it, or wire the UI to it as a "no key needed" mode. That mode needs real auth or rate limiting (Vercel Firewall or KV-based) before enabling `TRANSCRIBE_ACCESS_TOKEN`.
6. **Split `App.js`** (about 1,100 lines, inline styles) into components (Transport, Timeline, TranscriptPanel), and add tests for the delete and undo flows.
7. **Revisit `NEXT_SEG_PAD`:** snap `next.start` to the speech onset instead of cutting 200 ms into it.
8. Optional: persist projects (cuts and transcript) in IndexedDB so a reload does not lose work.

## To-do

- [x] **Done (2026-12-07):** the `ghp_…` string in the file name was a **live GitHub token**. It was revoked through GitHub's credential-revocation API and now returns 401.
- [ ] **URGENT:** check github.com/settings/security-log (and your repos) for activity between 2026-07-28 and 2026-12-07 that you don't recognise. The token was public for that whole time.
- [x] **Done:** the leaked SSH key is not accepted by GitHub (`Permission denied`). It is kept in `~/.secrets/waveline/`.
- [ ] If you ever added that key's public half to a server's `authorized_keys`, remove it there.
- [x] **Done:** history rewritten with `git filter-repo`, removing the key pair, `Test.m4a` and the swap file. GitHub `main` was force-pushed with the same app code production already ran. The repo has no forks and no other refs.
- [ ] GitHub can still serve the old commits (e.g. `0f55221`) to anyone who has their IDs. To purge them, ask GitHub Support to remove cached views and dangling commits for `Mosijabb/waveline`.
- [ ] The audit fixes are merged into local `main` and pushed as branch `audit/2026-12-07` (Vercel builds a preview). Check the preview (CSP, Groq call), then: `git push origin main`.
- [ ] In Vercel, check that `GROQ_API_KEY` is set only if you need it. Leave `TRANSCRIBE_ACCESS_TOKEN` unset unless you wire the proxy up deliberately.
- [ ] After the next deploy, open the site and check the browser console for CSP violations (fonts, Groq call).
- [ ] Migrate CRA to Vite (plan item 2).
- [ ] Move heavy audio work to a Web Worker and add a size or duration limit (plan item 3).
- [ ] Chunk long files for Groq (plan item 4).
- [ ] Decide whether to delete or productize `api/transcribe.js` (plan item 5).
- [ ] Decide on the page direction (RTL vs LTR) and the 200 ms next-segment pad.
