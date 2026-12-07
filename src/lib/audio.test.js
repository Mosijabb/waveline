import {
  fmt, fmtMs, fmtDur, fmtSRT, computePeaks, mergeRanges, keepRangesFrom,
  toEditedTime, spliceBuffer, encodeWAVBuffer, snapToSilence, segmentsFromWhisper,
} from './audio';

const fakeBuffer = (channels, sampleRate = 1000) => ({
  sampleRate, numberOfChannels: channels.length, length: channels[0].length,
  getChannelData: ch => channels[ch],
});

describe('formatters', () => {
  test('fmt', () => {
    expect(fmt(0)).toBe('0:00');
    expect(fmt(65.9)).toBe('1:05');
    expect(fmt(NaN)).toBe('0:00');
    expect(fmt(-1)).toBe('0:00');
  });
  test('fmtMs never shows 60 seconds', () => {
    expect(fmtMs(59.96)).toBe('1:00.0');
    expect(fmtMs(61.25)).toBe('1:01.3');
    expect(fmtMs(5)).toBe('0:05.0');
  });
  test('fmtDur never shows 60s in the minute form', () => {
    expect(fmtDur(12.34)).toBe('12.3s');
    expect(fmtDur(59.97)).toBe('1m 0s');
    expect(fmtDur(119.6)).toBe('2m 0s');
    expect(fmtDur(75)).toBe('1m 15s');
  });
  test('fmtSRT rounds without producing 1000 ms', () => {
    expect(fmtSRT(0)).toBe('00:00:00,000');
    expect(fmtSRT(1.9996)).toBe('00:00:02,000');
    expect(fmtSRT(3661.5)).toBe('01:01:01,500');
  });
});

describe('computePeaks', () => {
  test('handles files shorter than the number of points', () => {
    const p = computePeaks([new Float32Array([0.5, -0.8, 0.1])], 10);
    expect(p.length).toBe(10);
    expect(Math.max(...p)).toBeCloseTo(0.8);
  });
  test('uses the loudest channel', () => {
    const left = new Float32Array(100), right = new Float32Array(100).fill(0.4);
    const p = computePeaks([left, right], 10);
    expect(p[0]).toBeCloseTo(0.4);
  });
  test('empty input', () => {
    expect(computePeaks([new Float32Array(0)], 4).every(v => v === 0)).toBe(true);
  });
});

describe('ranges', () => {
  test('mergeRanges merges overlaps and touching ranges', () => {
    expect(mergeRanges([{ start: 5, end: 6 }, { start: 1, end: 2 }, { start: 1.5, end: 3 }, { start: 3, end: 4 }]))
      .toEqual([{ start: 1, end: 4 }, { start: 5, end: 6 }]);
  });
  test('mergeRanges does not mutate input', () => {
    const input = [{ start: 1, end: 2 }, { start: 1.5, end: 3 }];
    mergeRanges(input);
    expect(input[0]).toEqual({ start: 1, end: 2 });
  });
  test('keepRangesFrom', () => {
    expect(keepRangesFrom([{ start: 2, end: 3 }, { start: 0, end: 1 }], 10))
      .toEqual([{ start: 1, end: 2 }, { start: 3, end: 10 }]);
    expect(keepRangesFrom([{ start: 0, end: 10 }], 10)).toEqual([]);
    expect(keepRangesFrom([], 10)).toEqual([{ start: 0, end: 10 }]);
  });
  test('toEditedTime subtracts earlier cuts', () => {
    const cuts = [{ start: 2, end: 3 }, { start: 5, end: 7 }];
    expect(toEditedTime(1, cuts)).toBe(1);
    expect(toEditedTime(4, cuts)).toBe(3);
    expect(toEditedTime(2.5, cuts)).toBe(2);
    expect(toEditedTime(10, cuts)).toBe(7);
  });
});

describe('spliceBuffer', () => {
  test('keeps only the requested ranges with fades at the joins', () => {
    const sr = 1000;
    const data = new Float32Array(3000).fill(1);
    const out = spliceBuffer(fakeBuffer([data], sr), [{ start: 0, end: 1 }, { start: 2, end: 3 }], 8);
    expect(out.length).toBe(2000);
    expect(out.numberOfChannels).toBe(1);
    const c = out.channels[0];
    expect(c[0]).toBe(1);              // no fade at file start
    expect(c[999]).toBe(0);            // fade-out end of first range
    expect(c[1000]).toBe(0);           // fade-in start of second range
    expect(c[1500]).toBe(1);
    expect(c[1999]).toBe(1);           // no fade at file end
  });
  test('returns null when nothing is kept', () => {
    expect(spliceBuffer(fakeBuffer([new Float32Array(10)]), [])).toBeNull();
  });
});

describe('encodeWAVBuffer', () => {
  test('writes a valid 16-bit PCM header and interleaved samples', () => {
    const ab = encodeWAVBuffer({
      channels: [new Float32Array([1, -1]), new Float32Array([0, 2])],
      sampleRate: 8000, length: 2, numberOfChannels: 2,
    });
    const v = new DataView(ab);
    const str = (o, n) => String.fromCharCode(...new Uint8Array(ab, o, n));
    expect(str(0, 4)).toBe('RIFF');
    expect(str(8, 4)).toBe('WAVE');
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(8000);
    expect(v.getUint32(40, true)).toBe(8);
    expect(ab.byteLength).toBe(52);
    expect([0, 1, 2, 3].map(i => v.getInt16(44 + i * 2, true))).toEqual([32767, 0, -32767, 32767]);
  });
});

describe('snapToSilence', () => {
  test('moves segment end to the quietest point of the gap', () => {
    const peaks = new Float32Array(100).fill(0.5);
    peaks[15] = 0.01; // quiet spot at 1.5 s of a 10 s file
    const segs = [{ id: 0, start: 0, end: 1, text: 'a' }, { id: 1, start: 2, end: 3, text: 'b' }];
    const out = snapToSilence(segs, peaks, 10);
    expect(out[0].end).toBeGreaterThanOrEqual(1.5);
    expect(out[0].end).toBeLessThan(1.6);
    expect(out[1]).toEqual(segs[1]);
    expect(segs[0].end).toBe(1); // input untouched
  });
  test('no-op without peaks', () => {
    const segs = [{ id: 0, start: 0, end: 1 }];
    expect(snapToSilence(segs, null, 10)).toBe(segs);
  });
});

describe('segmentsFromWhisper', () => {
  test('uses segments when present and drops empty/invalid ones', () => {
    const out = segmentsFromWhisper({ segments: [
      { text: ' سلام ', start: 0, end: 1 }, { text: '  ', start: 1, end: 2 }, { text: 'x', start: null, end: 3 },
    ] }, 10);
    expect(out).toEqual([{ id: 0, text: 'سلام', start: 0, end: 1 }]);
  });
  test('falls back to splitting text into sentences', () => {
    const out = segmentsFromWhisper({ text: 'این یک جمله است. این هم یکی دیگر؟' }, 10);
    expect(out).toHaveLength(2);
    expect(out[1].start).toBe(5);
  });
  test('does not crash on an empty response', () => {
    expect(segmentsFromWhisper({}, 10)).toEqual([]);
    expect(segmentsFromWhisper(null, 10)).toEqual([]);
  });
});
