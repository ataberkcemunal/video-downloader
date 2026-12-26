import { box, cat, rd32, u32, zeros } from '../core/bytes.js';
import { audioEntry } from './mp4-writer.js';

// ── AAC (ADTS) ──
const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
export const aacEntry = (asc, ch, rate) => {
  const n = asc.length;
  const esds = box('esds', zeros(4), [3, 23 + n, 0, 1, 0, 4, 15 + n, 0x40, 0x15, 0, 0, 0], u32(0), u32(0), [5, n, ...asc, 6, 1, 2]);
  return audioEntry('mp4a', ch, rate, esds);
};
function aacInfo(b, p) {
  const obj = (b[p + 2] >> 6) + 1,
    idx = (b[p + 2] >> 2) & 15,
    ch = ((b[p + 2] & 1) << 2) | (b[p + 3] >> 6);
  const asc = [(obj << 3) | (idx >> 1), ((idx & 1) << 7) | (ch << 3)];
  return {
    kind: 'audio',
    timescale: AAC_RATES[idx],
    entries: [aacEntry(asc, ch || 2, AAC_RATES[idx])],
    sig: `${obj}/${idx}/${ch}`,
  };
}
export class AdtsParser {
  constructor() {
    this.rest = zeros(0);
    this.next = null;
  }
  reset() {
    this.rest = zeros(0);
    this.next = null;
  }
  /** pts: saniye (ya da null → kaldığı yerden) */
  push(u8, pts) {
    const b = this.rest.length ? cat([this.rest, u8]) : u8;
    const carried = this.rest.length > 0;
    const parts = [],
      samples = [];
    let p = 0,
      o = 0;
    while (p + 7 <= b.length) {
      if (b[p] !== 0xff || (b[p + 1] & 0xf6) !== 0xf0) {
        p++;
        continue;
      }
      const len = ((b[p + 3] & 3) << 11) | (b[p + 4] << 3) | (b[p + 5] >> 5);
      const hdr = b[p + 1] & 1 ? 7 : 9;
      if (len < hdr || ((b[p + 2] >> 2) & 15) > 12) {
        p++;
        continue;
      }
      if (p + len > b.length) break;
      const sig = `${b[p + 2] & 0xfd}/${b[p + 3] >> 6}`;
      if (sig !== this.sig) {
        this.sig = sig;
        this.info = aacInfo(b, p);
      }
      const sr = this.info.timescale;
      if (pts !== null && !(carried && !samples.length)) {
        // Küçük yuvarlama farklarını yok say, gerçek sıçramada zaman damgasına uy.
        const want = Math.round(pts * sr);
        if (this.next === null || Math.abs(want - this.next) > sr * 0.1) this.next = want;
        pts = null;
      }
      const d = ((b[p + 6] & 3) + 1) * 1024;
      if (this.next === null) this.next = 0;
      samples.push({ t: this.next, d, c: 0, s: len - hdr, k: true, o });
      this.next += d;
      parts.push(b.subarray(p + hdr, p + len));
      o += len - hdr;
      p += len;
    }
    this.rest = b.slice(p);
    return samples.length ? { data: cat(parts), runs: [{ info: this.info, samples }] } : null;
  }
}
/** Paketlenmiş ham AAC segmentleri (başında ID3 zaman damgası olabilir). */
export class AacDemuxer {
  constructor() {
    this.a = new AdtsParser();
  }
  reset() {
    this.a.reset();
  }
  push(u8) {
    let pts = null,
      p = 0;
    while (p + 10 < u8.length && u8[p] === 0x49 && u8[p + 1] === 0x44 && u8[p + 2] === 0x33) {
      const len = 10 + ((u8[p + 6] << 21) | (u8[p + 7] << 14) | (u8[p + 8] << 7) | u8[p + 9]);
      const txt = String.fromCharCode(...u8.subarray(p, Math.min(p + len, p + 400)));
      const i = txt.indexOf('transportStreamTimestamp\0');
      if (i >= 0) pts = ((u8[p + i + 25 + 3] & 1) * 4294967296 + rd32(u8, p + i + 25 + 4)) / 90000;
      p += len;
    }
    const r = this.a.push(u8.subarray(p), pts);
    return r ? [r] : [];
  }
  flush() {
    return [];
  }
}
