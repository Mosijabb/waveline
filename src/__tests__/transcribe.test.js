/**
 * @jest-environment node
 */
import handler, { validateBody, MAX_AUDIO_BYTES } from '../../api/transcribe';

const mockRes = () => {
  const res = { statusCode: 200, headers: {}, body: undefined };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.status = c => { res.statusCode = c; return res; };
  res.json = b => { res.body = b; return res; };
  res.send = b => { res.body = b; return res; };
  return res;
};

// Jest 27's node environment lacks these web globals (Vercel's Node runtime has them).
if (typeof global.Blob === 'undefined') global.Blob = require('buffer').Blob;
if (typeof global.FormData === 'undefined') {
  global.FormData = class { constructor() { this.entries = []; } append(k, v, n) { this.entries.push([k, v, n]); } };
}

const TOKEN = 'test-token';
const okAudio = Buffer.from('RIFF....WAVEfmt ').toString('base64');

describe('validateBody', () => {
  test('rejects missing / non-string audio', () => {
    expect(validateBody(undefined).status).toBe(400);
    expect(validateBody({}).status).toBe(400);
    expect(validateBody({ audioBase64: 123 }).status).toBe(400);
  });
  test('rejects invalid base64', () => {
    expect(validateBody({ audioBase64: 'not base64!!' }).status).toBe(400);
  });
  test('rejects oversized audio', () => {
    const big = Buffer.alloc(MAX_AUDIO_BYTES + 10).toString('base64');
    expect(validateBody({ audioBase64: big }).status).toBe(413);
  });
  test('rejects unsupported mime types', () => {
    expect(validateBody({ audioBase64: okAudio, mimeType: 'text/html' }).status).toBe(415);
  });
  test('accepts valid audio and maps extension', () => {
    const v = validateBody({ audioBase64: okAudio, mimeType: 'audio/mpeg' });
    expect(v.error).toBeUndefined();
    expect(v.ext).toBe('mp3');
    expect(v.buf.length).toBeGreaterThan(0);
  });
});

describe('handler', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; delete global.fetch; });

  test('is disabled (404) when no access token is configured', async () => {
    delete process.env.TRANSCRIBE_ACCESS_TOKEN;
    const res = mockRes();
    await handler({ method: 'POST', headers: {}, body: { audioBase64: okAudio } }, res);
    expect(res.statusCode).toBe(404);
  });

  test('rejects non-POST', async () => {
    process.env.TRANSCRIBE_ACCESS_TOKEN = TOKEN;
    const res = mockRes();
    await handler({ method: 'GET', headers: {} }, res);
    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toBe('POST');
  });

  test('rejects missing or wrong bearer token', async () => {
    process.env.TRANSCRIBE_ACCESS_TOKEN = TOKEN;
    process.env.GROQ_API_KEY = 'x';
    for (const authorization of [undefined, 'Bearer nope', TOKEN]) {
      const res = mockRes();
      await handler({ method: 'POST', headers: { authorization }, body: { audioBase64: okAudio } }, res);
      expect(res.statusCode).toBe(401);
    }
  });

  test('returns 400 for bad body without calling upstream', async () => {
    process.env.TRANSCRIBE_ACCESS_TOKEN = TOKEN;
    process.env.GROQ_API_KEY = 'x';
    global.fetch = jest.fn();
    const res = mockRes();
    await handler({ method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: {} }, res);
    expect(res.statusCode).toBe(400);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('proxies valid requests and hides upstream error details', async () => {
    process.env.TRANSCRIBE_ACCESS_TOKEN = TOKEN;
    process.env.GROQ_API_KEY = 'x';
    const req = { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: { audioBase64: okAudio } };

    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ text: 'سلام', segments: [] }) });
    let res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.text).toBe('سلام');
    expect(global.fetch).toHaveBeenCalledTimes(1);

    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({ error: { message: 'secret detail' } }) });
    res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(502);
    expect(JSON.stringify(res.body)).not.toMatch(/secret detail/);
    spy.mockRestore();
  });
});
