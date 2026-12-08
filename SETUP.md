# Waveline setup

This sets up the Persian audio editor from a fresh clone. Running it locally takes about
5 minutes, and a first Vercel deploy takes about 15 more.

## 1. Prerequisites

| What | Required? | Notes |
|---|---|---|
| Git | required | |
| Node.js and npm | required | No version is pinned (no `engines` field, no `.nvmrc`). Tests and build pass on Node 24.18. The toolchain is Create React App 5 (`react-scripts` 5.0.1). |
| Groq account and API key | required for transcription | Each user enters their own key in the app. Without one you can still load, cut and save audio. |
| Vercel account | for deploying | Production is a Vercel project that deploys `main` from GitHub. |
| Vercel CLI (`npm i -g vercel`) | optional | Only needed to set env vars or deploy from the command line. |

## 2. Get the code

```bash
git clone git@github.com:Mosijabb/waveline.git
cd waveline            # default branch: main
```

## 3. Install

```bash
npm install
```

`npm audit` then reports about 78 issues. They are all in the CRA build toolchain, and none is
in the code shipped to the browser (AUDIT_REPORT.md, finding 18). They go away with the planned
Vite migration.

## 4. Configuration

There is no `.env` file, because the UI needs no server configuration.

| Name | Required? | What it is | Where to get it | Where it goes |
|---|---|---|---|---|
| Groq API key | required to transcribe | The key the browser uses to call `api.groq.com` (Whisper `whisper-large-v3`, language `fa`) | Groq Console → API Keys | Typed into the app's Settings and stored in that browser's `localStorage` (`groq_key`). It never reaches the server. |
| `TRANSCRIBE_ACCESS_TOKEN` | optional | Turns on the `api/transcribe.js` proxy. If it is unset, the route returns 404. Callers must send it as `Authorization: Bearer …`. | Any long random string you make | Vercel → Project → Settings → Environment Variables |
| `GROQ_API_KEY` | optional (proxy only) | The server's Groq key that the proxy uses | Groq Console → API Keys | Vercel environment variables |

The UI does not call the proxy, so leave both Vercel variables unset unless you wire the proxy
up on purpose. It has no rate limit yet (AUDIT_REPORT.md, plan item 5).

## 5. External services

1. **Groq:** sign in to the Groq Console, create an API key and copy it. Groq caps uploads at
   about 25 MB. The app warns above that size.
2. **Vercel:** only needed for deploying. See step 8.

## 6. Run locally

```bash
npm start              # http://localhost:3000 ; use PORT=5100 npm start to pick another port
```

First run:

1. Settings opens by itself and asks for the Groq key. Paste it and save.
2. Drop or choose an audio file, then press Transcribe.
3. Select a segment or drag over the waveform, and cut with Del or Backspace (Ctrl/Cmd+Z to
   undo).
4. Save the edited audio as WAV, and export the transcript as SRT or TXT. The exports follow the
   edited timeline.

`npm start` serves only the UI. It does not serve `api/`, and it does not apply the headers in
`vercel.json`, so CSP problems only show up on Vercel.

## 7. Verify

```bash
CI=true npm test -- --watchAll=false
npm run build
```

Passing looks like this:

- **Tests:** `Test Suites: 3 passed, 3 total` and `Tests: 32 passed, 32 total`. The suites are
  `src/App.test.js` (UI smoke tests), `src/lib/audio.test.js` (audio helpers) and
  `src/__tests__/transcribe.test.js` (the proxy, which needs no env vars).
- **Build:** `Compiled successfully.`, with the output in `build/`. A Node deprecation warning
  about `fs.F_OK` is harmless.

## 8. Deploy to production

Production is the Vercel project linked to GitHub `Mosijabb/waveline`. **Every push to `main`
deploys to production.** Push only what you have tested locally.

From zero (a new Vercel project):

1. Vercel → Add New → Project → import `Mosijabb/waveline`.
2. Framework preset: **Create React App** (auto-detected). Build command `npm run build`,
   output directory `build`. `vercel.json` only adds headers.
3. Environment variables: none are needed. For the optional proxy, see step 4.
4. Deploy.

After each production deploy (**live site**):

```bash
curl -sI https://<your-domain>/ | grep -i content-security-policy        # the policy from vercel.json
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<your-domain>/api/transcribe   # 404 while the proxy is off
```

Then open the site, transcribe a short clip, and check the browser console. There should be no
"Refused to …" CSP errors for the fonts or for the call to `api.groq.com`.

To roll back, use Vercel → Deployments → Instant Rollback, or `git revert` on `main` and push.

## 9. Troubleshooting

| Problem | Cause and fix |
|---|---|
| `npm test` never ends | It starts in watch mode. Use `CI=true npm test -- --watchAll=false`. |
| "Groq rejected the API key (401)" | Wrong or revoked key. Fix it in Settings. |
| "File too large for Groq" (413) | Groq's upload cap is about 25 MB. Shorten or re-encode the file. Chunking is planned. |
| "Groq rate limit reached (429)" | Wait and retry. |
| The tab slows down or crashes on long recordings | The whole file is decoded into memory, roughly 23 MB per stereo minute at 48 kHz. The app warns above 150 MB. Use shorter files for now (a Web Worker is planned). |
| A CSP error appears on Vercel but not locally | The dev server ignores `vercel.json`. Add any new external host to `connect-src` (or the relevant directive) in `vercel.json`. |
| `/api/transcribe` returns 404 | Expected: the proxy is off unless `TRANSCRIBE_ACCESS_TOKEN` is set. |

See also: [README.md](README.md) (status and next steps) · [AUDIT_REPORT.md](AUDIT_REPORT.md)
