// Server-side proxy to Groq Whisper.
//
// NOTE: the current frontend does NOT call this endpoint; it sends audio to
// Groq directly with the user's own key (stored in their browser). This
// function spends the deployment owner's GROQ_API_KEY, so it is locked down:
//
//   * Disabled (404) unless TRANSCRIBE_ACCESS_TOKEN is set in the environment.
//   * Callers must send `Authorization: Bearer <TRANSCRIBE_ACCESS_TOKEN>`.
//   * Only POST with a JSON body { audioBase64, mimeType? } is accepted.
//   * Decoded audio is capped at MAX_AUDIO_BYTES (Vercel's request body
//     limit is ~4.5 MB, and base64 adds ~33%).
//   * No CORS headers are sent, so browsers on other origins cannot read
//     the response.
//   * Upstream errors are logged server-side; clients get a generic message.
import crypto from 'crypto';

export const MAX_AUDIO_BYTES = 3 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 55_000;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const ALLOWED_TYPES = {
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a',
  'audio/flac': 'flac', 'audio/x-flac': 'flac',
  'audio/ogg': 'ogg', 'audio/webm': 'webm',
};

const safeEqual = (a, b) => {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
};

// Returns { buf, mimeType, ext } or { error, status }.
export function validateBody(body) {
  if (!body || typeof body !== 'object') return { status: 400, error: 'Expected a JSON body' };
  const { audioBase64, mimeType = 'audio/wav' } = body;
  if (typeof audioBase64 !== 'string' || !audioBase64.length)
    return { status: 400, error: 'audioBase64 must be a non-empty string' };
  // Cheap size check before decoding.
  if (Math.floor(audioBase64.length * 3 / 4) > MAX_AUDIO_BYTES + 3)
    return { status: 413, error: `Audio too large (max ${MAX_AUDIO_BYTES / 1024 / 1024} MB)` };
  if (audioBase64.length % 4 !== 0 || !BASE64_RE.test(audioBase64))
    return { status: 400, error: 'audioBase64 is not valid base64' };
  const ext = ALLOWED_TYPES[String(mimeType).toLowerCase()];
  if (!ext) return { status: 415, error: 'Unsupported mimeType' };
  const buf = Buffer.from(audioBase64, 'base64');
  if (buf.length > MAX_AUDIO_BYTES)
    return { status: 413, error: `Audio too large (max ${MAX_AUDIO_BYTES / 1024 / 1024} MB)` };
  return { buf, mimeType: String(mimeType).toLowerCase(), ext };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  const accessToken = process.env.TRANSCRIBE_ACCESS_TOKEN;
  if (!accessToken) return res.status(404).json({ error: 'Not found' });

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const auth = req.headers?.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || !safeEqual(token, accessToken)) return res.status(401).json({ error: 'Unauthorized' });

  const groqKey = process.env.GROQ_API_KEY;
  if (!groqKey) return res.status(500).json({ error: 'Server not configured' });

  const v = validateBody(req.body);
  if (v.error) return res.status(v.status).json({ error: v.error });

  try {
    const fd = new FormData();
    fd.append('file', new Blob([v.buf], { type: v.mimeType }), `audio.${v.ext}`);
    fd.append('model', 'whisper-large-v3');
    fd.append('response_format', 'verbose_json');
    fd.append('language', 'fa');
    fd.append('timestamp_granularities[]', 'segment');

    const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${groqKey}` },
      body: fd,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    if (!r.ok) {
      console.error('Groq transcription failed with HTTP', r.status);
      const status = r.status === 429 ? 429 : 502;
      return res.status(status).json({ error: status === 429 ? 'Rate limited, try again later' : 'Transcription failed' });
    }
    return res.status(200).json(await r.json());
  } catch (err) {
    console.error('Transcription proxy error:', err?.name || 'Error');
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return res.status(timedOut ? 504 : 502).json({ error: timedOut ? 'Transcription timed out' : 'Transcription failed' });
  }
}
