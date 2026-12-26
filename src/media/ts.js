import { box, cat, rd16, same, u16, u32, zeros } from '../core/bytes.js';
import { DrmError } from '../core/util.js';
import { AdtsParser } from './aac.js';
import { videoEntry } from './mp4-writer.js';

// ── MPEG-TS (H.264 + AAC) ──
function parseSps(nal) {
  const b = [];
  for (let i = 1; i < nal.length; i++) {
    if (i > 2 && nal[i] === 3 && !nal[i - 1] && !nal[i - 2]) continue;
    b.push(nal[i]);
  }
  let pos = 24;
  const bit = () => {
    const v = (b[pos >> 3] >> (7 - (pos & 7))) & 1;
    pos++;
    return v;
  };
  const bits = (n) => {
    let v = 0;
    while (n--) v = v * 2 + bit();
    return v;
  };
  const ue = () => {
    let z = 0;
    while (!bit() && z < 32) z++;
    return 2 ** z - 1 + bits(z);
  };
  const se = () => {
    const k = ue();
    return k & 1 ? (k + 1) / 2 : -k / 2;
  };
  ue();
  let chroma = 1;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128].includes(b[0])) {
    chroma = ue();
    if (chroma === 3) bit();
    ue();
    ue();
    bit();
    if (bit())
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++)
        if (bit()) {
          let last = 8,
            nx = 8;
          for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
            if (nx) nx = (last + se() + 256) % 256;
            last = nx || last;
          }
        }
  }
  ue();
  const poc = ue();
  if (poc === 0) ue();
  else if (poc === 1) {
    bit();
    se();
    se();
    for (let n = Math.min(ue(), 255); n > 0; n--) se();
  }
  ue();
  bit();
  const w = (ue() + 1) * 16,
    hm = ue() + 1,
    frame = bit();
  if (!frame) bit();
  bit();
  const h = hm * 16 * (2 - frame);
  let cw = 0,
    chh = 0;
  if (bit()) {
    const l = ue(),
      r = ue(),
      t = ue(),
      bo = ue();
    cw = (l + r) * (chroma === 1 || chroma === 2 ? 2 : 1);
    chh = (t + bo) * (chroma === 1 ? 2 : 1) * (2 - frame);
  }
  return { w: w - cw, h: h - chh };
}
function* nals(b) {
  let start = -1;
  for (let i = 0; i + 2 < b.length; i++) {
    if (b[i + 2] > 1) {
      i += 2;
      continue;
    }
    if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) {
      if (start >= 0) {
        let e = i;
        while (e > start && b[e - 1] === 0) e--;
        yield b.subarray(start, e);
      }
      start = i + 3;
      i += 2;
    }
  }
  if (start >= 0) {
    let e = b.length;
    while (e > start && b[e - 1] === 0) e--;
    yield b.subarray(start, e);
  }
}
/** Annex B karesini MP4 örneğine çevirir; parametre setleri varsa örnek tanımını da verir. */
export function avcFrame(body) {
  const keep = [],
    ps = [];
  let key = false,
    sps = null,
    entry = null;
  for (const n of nals(body)) {
    const t = n[0] & 31;
    if (t === 7) {
      sps = n;
      ps.push(n);
    } else if (t === 8) ps.push(n);
    else if (t === 5) {
      key = true;
      keep.push(n);
    } else if (t && t !== 9 && t !== 12) keep.push(n);
  }
  if (sps && ps.length > 1) {
    const pps = ps.filter((n) => (n[0] & 31) === 8);
    const { w, h } = parseSps(sps);
    const avcC = box(
      'avcC',
      [1, sps[1], sps[2], sps[3], 0xff, 0xe1],
      u16(sps.length),
      sps,
      [pps.length],
      ...pps.flatMap((n) => [u16(n.length), n]),
    );
    entry = videoEntry('avc1', w, h, avcC);
  }
  return { parts: keep.flatMap((n) => [u32(n.length), n]), key: key || !!sps, entry };
}
export function tsStart(b) {
  // Bazı siteler TS'in önüne sahte resim başlığı ekler; gerçek eşzamanlama noktasını ara.
  for (let i = 0; i < Math.min(b.length - 376, 65536); i++) if (b[i] === 0x47 && b[i + 188] === 0x47 && b[i + 376] === 0x47) return i;
  return b.length === 188 && b[0] === 0x47 ? 0 : -1;
}
export class TsDemuxer {
  constructor() {
    this.streams = {};
    this.adts = new AdtsParser();
    this.rest = zeros(0);
    this.synced = false;
    this.unsupported = new Set();
  }
  reset() {
    this.adts.reset();
    this.rest = zeros(0);
    this.ref = undefined;
    this.synced = false;
    for (const s of Object.values(this.streams)) s.pes = null;
  }
  unwrap(t) {
    if (this.ref === undefined) this.ref = t;
    while (t - this.ref < -4294967296) t += 8589934592;
    while (t - this.ref > 4294967296) t -= 8589934592;
    this.ref = t;
    return t;
  }
  push(u8) {
    const b = this.rest.length ? cat([this.rest, u8]) : u8;
    let p = 0;
    if (!this.synced) {
      p = tsStart(b);
      if (p < 0) {
        this.rest = b.slice(-1000);
        return [];
      }
      this.synced = true;
    }
    this.vid = [];
    this.aud = [];
    for (; p + 188 <= b.length; p += 188) {
      if (b[p] !== 0x47) {
        const q = tsStart(b.subarray(p));
        if (q < 0) {
          p = b.length;
          break;
        }
        p += q;
      }
      const pusi = b[p + 1] & 0x40,
        pid = ((b[p + 1] & 31) << 8) | b[p + 2],
        af = (b[p + 3] >> 4) & 3;
      let o = p + 4;
      const end = p + 188;
      if (af & 2) o += 1 + b[o];
      if (!(af & 1) || o >= end) continue;
      if (pid === 0) {
        if (pusi) o += 1 + b[o];
        const n = o + 3 + (rd16(b, o + 1) % 4096) - 4;
        for (o += 8; o + 4 <= n; o += 4)
          if (rd16(b, o)) {
            this.pmt = rd16(b, o + 2) & 0x1fff;
            break;
          }
      } else if (pid === this.pmt) {
        if (pusi) o += 1 + b[o];
        if (b[o] !== 2) continue;
        const n = Math.min(end, o + 3 + (rd16(b, o + 1) & 0xfff) - 4);
        for (o += 12 + (rd16(b, o + 10) & 0xfff); o + 5 <= n; o += 5 + (rd16(b, o + 3) & 0xfff)) {
          const type = b[o],
            id = rd16(b, o + 1) & 0x1fff;
          if (this.streams[id]) continue;
          if ([0xdb, 0xcf, 0xc1, 0xc2].includes(type)) throw new DrmError();
          const kind = { 0x1b: 'v', 0x0f: 'a' }[type];
          if (kind && !Object.values(this.streams).some((s) => s.kind === kind)) this.streams[id] = { kind, pes: null };
          else if (!kind && [1, 2, 3, 4, 0x10, 0x11, 0x24, 0x33, 0x81, 0x87].includes(type)) this.unsupported.add(type);
        }
      } else if (this.streams[pid]) {
        const s = this.streams[pid];
        if (pusi) {
          this.endPes(s);
          s.pes = [];
        }
        if (s.pes) s.pes.push(b.subarray(o, end));
      }
    }
    this.rest = b.slice(p);
    return this.drain();
  }
  flush() {
    this.vid = [];
    this.aud = [];
    for (const s of Object.values(this.streams)) this.endPes(s);
    this.rest = zeros(0);
    this.synced = false;
    return this.drain();
  }
  endPes(s) {
    if (!s.pes) return;
    const b = cat(s.pes);
    s.pes = null;
    if (b.length < 9 || b[2] !== 1) return;
    const ts = (o) =>
      this.unwrap(((b[o] >> 1) & 7) * 1073741824 + ((b[o + 1] << 22) | ((b[o + 2] >> 1) << 15) | (b[o + 3] << 7) | (b[o + 4] >> 1)));
    const f = b[7] >> 6;
    const pts = f & 2 ? ts(9) : null,
      dts = f === 3 ? ts(14) : pts;
    const body = b.subarray(9 + b[8]);
    if (s.kind === 'a') {
      const r = this.adts.push(body, pts === null ? null : pts / 90000);
      if (r) this.aud.push(r);
      return;
    }
    const { parts, key, entry } = avcFrame(body);
    if (entry && (!this.vinfo || !same(this.vinfo.entries[0], entry))) this.vinfo = { kind: 'video', timescale: 90000, entries: [entry] };
    if (!parts.length || !this.vinfo) return;
    if (pts === null) {
      this.vid[this.vid.length - 1]?.parts.push(...parts);
      return;
    }
    this.vid.push({ info: this.vinfo, pts, dts, k: key, parts });
  }
  drain() {
    const out = [...this.aud];
    for (let i = 0; i < this.vid.length;) {
      const info = this.vid[i].info,
        parts = [],
        samples = [];
      let o = 0;
      for (; i < this.vid.length && this.vid[i].info === info; i++) {
        const f = this.vid[i],
          data = cat(f.parts),
          nx = this.vid[i + 1];
        if (nx && nx.dts > f.dts) this.fd = nx.dts - f.dts;
        parts.push(data);
        samples.push({ t: f.dts, d: this.fd || 3000, c: f.pts - f.dts, s: data.length, k: f.k, o });
        o += data.length;
      }
      out.push({ data: cat(parts), runs: [{ info, samples }] });
    }
    return out;
  }
}
