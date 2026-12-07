# Waveline

In-browser audio editor for Persian (Farsi) recordings. Load an audio file, transcribe it with Groq Whisper, then cut segments or any selected range and save the edited audio as WAV. Transcripts export as SRT or TXT.

Everything runs in the browser. Transcription calls Groq directly with the user's own API key, which is stored in that browser's localStorage.

## Run

```bash
npm install
npm start            # dev server (set PORT=5100 to pick a port)
CI=true npm test -- --watchAll=false
npm run build        # production build in build/
```

## Layout

- `src/App.js`: the whole UI (one component).
- `src/lib/audio.js`: pure audio and time helpers (peaks, splice with crossfade, WAV encoding, silence snapping, Whisper parsing), with unit tests.
- `api/transcribe.js`: optional Vercel function that proxies to Groq using the server's `GROQ_API_KEY`. The UI does not use it. It stays disabled (404) unless `TRANSCRIBE_ACCESS_TOKEN` is set, and callers must send that token as a Bearer header.
- `vercel.json`: security headers (CSP) and caching.
- `_archive/`: unused files kept for reference.

## Keyboard

Space play/pause · ←/→ seek 5 s (Shift: 10 s) · drag on the waveform to select · Del/Backspace cut · Ctrl/Cmd+Z undo · +/- or Ctrl+wheel zoom · Shift+Alt+←/→ nudge selection end · Esc clear selection.

Built with Create React App, which is deprecated. See AUDIT_REPORT.md for the migration plan.
