# Waveline: ship report

_Updated 2026-12-12._ Central report: `~/projects/PORTFOLIO_REPORT.md`.

**Verdict: live (Vercel, from `main`); this round's settings change is pushed.** Waveline stays a separate product (owner decision).

| Change | Why |
|---|---|
| Settings: Whisper model (large v3 / large v3 turbo) and spoken language (Persian / English / auto), stored in the browser | Requirement: models selectable in Settings (the model and language were hard-coded) |
| Settings: **Test** checks the key against Groq's model list and that the chosen model is offered | Users can verify their key before a long upload |
| 2 new tests (34 total); production build passes | |

The key stays in the user's browser and goes only to `api.groq.com`, which the CSP allows. The optional server proxy `api/transcribe` remains locked behind `TRANSCRIBE_ACCESS_TOKEN`.

**Owner checks after this deploy:** open the live site, open Settings, test a key, and transcribe a short Persian clip. Also review the GitHub security log, which is still open from the 2026-12-07 incident.
