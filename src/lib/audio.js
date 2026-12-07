// Pure helpers (no React, no DOM) so they can be unit-tested.

export const CROSSFADE_MS = 8; // ms of linear fade at each splice point

// ─── time formatting ──────────────────────────────────────────────
// All formatters round to the displayed precision first, so values such as
// 59.96 s never render as "0:60.0" and SRT never prints ",1000".
const ok = s => Number.isFinite(s) && s >= 0;

export const fmt = s => {
  if (!ok(s)) return '0:00';
  const t = Math.floor(s);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

export const fmtMs = s => {
  if (!ok(s)) return '0:00.0';
  const d = Math.round(s * 10); // tenths
  const m = Math.floor(d / 600), rem = (d % 600) / 10;
  return `${m}:${rem.toFixed(1).padStart(4, '0')}`;
};

export const fmtDur = s => {
  if (!ok(s)) return '0s';
  if (s < 60) {
    const r = Math.round(s * 10) / 10;
    if (r < 60) return `${r.toFixed(1)}s`;
  }
  const t = Math.round(s);
  return `${Math.floor(t / 60)}m ${t % 60}s`;
};

export const fmtSRT = s => {
  const totalMs = ok(s) ? Math.round(s * 1000) : 0;
  const h = Math.floor(totalMs / 3600000);
  const m = Math.floor((totalMs % 3600000) / 60000);
  const sc = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return [h, m, sc].map(n => String(n).padStart(2, '0')).join(':') + ',' + String(ms).padStart(3, '0');
};

// ─── peaks ────────────────────────────────────────────────────────
// channels: array of Float32Array. Uses the max |sample| across all
// channels, so a stereo file with one silent channel still shows a waveform.
export const computePeaks = (channels, numPts = 4000) => {
  const peaks = new Float32Array(numPts);
  const len = channels[0]?.length || 0;
  if (!len) return peaks;
  for (let i = 0; i < numPts; i++) {
    const a = Math.floor((i * len) / numPts);
    const b = Math.max(a + 1, Math.floor(((i + 1) * len) / numPts));
    let max = 0;
    for (const ch of channels)
      for (let j = a; j < b && j < len; j++) { const v = Math.abs(ch[j]); if (v > max) max = v; }
    peaks[i] = max;
  }
  return peaks;
};

// ─── ranges ───────────────────────────────────────────────────────
export const mergeRanges = ranges => {
  const sorted = [...ranges].sort((a, b) => a.start - b.start), out = [];
  for (const r of sorted)
    if (out.length && r.start <= out[out.length - 1].end + 0.001)
      out[out.length - 1].end = Math.max(out[out.length - 1].end, r.end);
    else out.push({ ...r });
  return out;
};

// Complement of the deleted ranges within [0, duration].
export const keepRangesFrom = (deletedRanges, duration) => {
  const keep = [];
  let cur = 0;
  for (const d of mergeRanges(deletedRanges)) {
    if (d.start > cur + 0.001) keep.push({ start: cur, end: Math.min(d.start, duration) });
    cur = Math.max(cur, d.end);
  }
  if (cur < duration - 0.001) keep.push({ start: cur, end: duration });
  return keep.filter(r => r.end > r.start);
};

// Map a time on the original timeline to the edited (post-cut) timeline.
// Times that fall inside a cut collapse to the cut point.
export const toEditedTime = (t, deletedRanges) => {
  let removed = 0;
  for (const r of mergeRanges(deletedRanges)) {
    if (r.start >= t) break;
    removed += Math.min(r.end, t) - r.start;
  }
  return Math.max(0, t - removed);
};

// ─── splice with cross-fade at cut points ─────────────────────────
// orig: { sampleRate, numberOfChannels, length, getChannelData(ch) } (AudioBuffer-like)
export const spliceBuffer = (orig, keepRanges, crossfadeMs = CROSSFADE_MS) => {
  const sr = orig.sampleRate, nCh = orig.numberOfChannels;
  const dur = orig.length / sr;
  // start = ceil  → never keep audio from before a cut ends
  // end   = floor → never keep audio past where the next cut begins
  const ranges = keepRanges
    .map(r => ({
      start: r.start <= 0.0001 ? 0 : Math.ceil(r.start * sr),
      end: r.end >= dur - 0.0001 ? orig.length : Math.floor(r.end * sr),
    }))
    .filter(r => r.end > r.start);
  if (!ranges.length) return null;

  const total = ranges.reduce((a, r) => a + (r.end - r.start), 0);
  const fadeSamples = Math.max(1, Math.round(crossfadeMs * sr / 1000));

  const channels = [];
  for (let ch = 0; ch < nCh; ch++) {
    const src = orig.getChannelData(ch), dst = new Float32Array(total);
    let off = 0;
    for (let ri = 0; ri < ranges.length; ri++) {
      const r = ranges[ri], len = r.end - r.start;
      dst.set(src.subarray(r.start, r.end), off);
      const fade = Math.min(fadeSamples, Math.floor(len / 4));
      if (ri > 0 && fade > 0) // fade-in (not on the first range)
        for (let i = 0; i < fade; i++) dst[off + i] *= i / fade;
      if (ri < ranges.length - 1 && fade > 0) // fade-out (not on the last range)
        for (let i = 0; i < fade; i++) dst[off + len - 1 - i] *= i / fade;
      off += len;
    }
    channels.push(dst);
  }
  return { channels, sampleRate: sr, length: total, numberOfChannels: nCh };
};

// ─── 16-bit PCM WAV encoding ──────────────────────────────────────
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export const encodeWAVBuffer = ({ channels, sampleRate, length, numberOfChannels: nCh }) => {
  const data = length * nCh * 2, ab = new ArrayBuffer(44 + data), v = new DataView(ab);
  const s = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); v.setUint32(4, 36 + data, true); s(8, 'WAVE'); s(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nCh, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * nCh * 2, true);
  v.setUint16(32, nCh * 2, true); v.setUint16(34, 16, true);
  s(36, 'data'); v.setUint32(40, data, true);
  const q = x => Math.round(Math.max(-1, Math.min(1, x)) * 0x7FFF);
  if (LITTLE_ENDIAN) {
    // Typed-array write is several times faster than DataView per sample.
    const out = new Int16Array(ab, 44, length * nCh);
    if (nCh === 1) { const c = channels[0]; for (let i = 0; i < length; i++) out[i] = q(c[i]); }
    else for (let i = 0, k = 0; i < length; i++) for (let ch = 0; ch < nCh; ch++) out[k++] = q(channels[ch][i]);
  } else {
    let off = 44;
    for (let i = 0; i < length; i++)
      for (let ch = 0; ch < nCh; ch++) { v.setInt16(off, q(channels[ch][i]), true); off += 2; }
  }
  return ab;
};

export const encodeWAV = spliced => new Blob([encodeWAVBuffer(spliced)], { type: 'audio/wav' });

// ─── snap segment ends to silence ─────────────────────────────────
// Whisper timestamps land mid-audio. Move each segment's end to the
// quietest point in the gap before the next segment.
export const snapToSilence = (segs, peaks, duration) => {
  if (!peaks || !duration || segs.length === 0) return segs;
  const result = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = { ...segs[i] };
    const next = segs[i + 1];
    if (next) {
      const gapStart = seg.end, gapEnd = next.start;
      if (gapEnd > gapStart + 0.02) {
        let minPeak = Infinity, bestTime = gapStart;
        const step = 0.005; // 5 ms
        const n = Math.floor((gapEnd - gapStart) / step);
        for (let k = 0; k <= n; k++) {
          const t = gapStart + k * step;
          const peak = peaks[Math.floor((t / duration) * peaks.length)] || 0;
          if (peak < minPeak) { minPeak = peak; bestTime = t; }
        }
        seg.end = bestTime;
      }
    }
    result.push(seg);
  }
  return result;
};

// ─── transcription response → segments ────────────────────────────
export const segmentsFromWhisper = (data, duration) => {
  if (Array.isArray(data?.segments) && data.segments.length)
    return data.segments
      .filter(s => typeof s.text === 'string' && s.text.trim() && Number.isFinite(s.start) && Number.isFinite(s.end))
      .map((s, i) => ({ id: i, text: s.text.trim(), start: s.start, end: s.end }));
  const text = typeof data?.text === 'string' ? data.text : '';
  const parts = text.split(/([؟?!.]+)/g), sents = [];
  for (let i = 0; i < parts.length; i += 2) {
    const t = (parts[i] || '').trim();
    if (t.length > 3) sents.push(t + (parts[i + 1] || ''));
  }
  const step = (duration || 60) / Math.max(sents.length, 1);
  return sents.map((t, i) => ({ id: i, text: t.trim(), start: i * step, end: (i + 1) * step }));
};
