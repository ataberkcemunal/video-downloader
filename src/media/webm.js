import { box, cat, rd16, u16, zeros } from '../core/bytes.js';
import { L } from '../core/env.js';
import { DrmError } from '../core/util.js';
import { ByteQueue } from './mp4-demuxer.js';
import { audioEntry, videoEntry } from './mp4-writer.js';

// ── WebM / Matroska (VP8, VP9, AV1, Opus) ──
export class WebmDemuxer {
  constructor() {
    this.q = new ByteQueue();
    this.tracks = {};
    this.scale = 1e6;
    this.cluster = 0;
  }
  reset() {
    this.q.clear();
  }
  static vint(b, p, keep) {
    if (p >= b.length || !b[p]) return null;
    let n = 1,
      m = 0x80;
    while (!(b[p] & m)) {
      m >>= 1;
      n++;
    }
    if (p + n > b.length) return null;
    let v = keep ? b[p] : b[p] & (m - 1),
      ones = (b[p] & (m - 1)) === m - 1;
    for (let i = 1; i < n; i++) {
      v = v * 256 + b[p + i];
      if (b[p + i] !== 255) ones = false;
    }
    return { v, n, unknown: ones };
  }
  static *els(b, p = 0) {
    while (p < b.length) {
      const id = WebmDemuxer.vint(b, p, true);
      const sz = id && WebmDemuxer.vint(b, p + id.n);
      if (!sz) return;
      const from = p + id.n + sz.n;
      yield { id: id.v, d: b.subarray(from, from + sz.v) };
      p = from + sz.v;
    }
  }
  static uint(d) {
    let v = 0;
    for (const x of d) v = v * 256 + x;
    return v;
  }
  push(u8) {
    const q = this.q;
    q.push(u8);
    this.pend = [];
    while (q.size && q.size >= q.need) {
      const b = q.view();
      const id = WebmDemuxer.vint(b, 0, true),
        sz = id && WebmDemuxer.vint(b, id.n);
      if (!sz) {
        if (b.length > 12) throw new Error(L('WebM verisi bozuk', 'The WebM data is corrupted'));
        break;
      }
      const hdr = id.n + sz.n;
      if (id.v === 0x18538067 || id.v === 0x1f43b675) {
        q.take(hdr);
        q.need = 0;
        continue;
      } // Segment, Cluster: içine gir
      if (q.size < hdr + sz.v) {
        q.need = hdr + sz.v;
        break;
      }
      q.need = 0;
      this.element(id.v, q.take(hdr + sz.v).subarray(hdr));
    }
    return this.drain();
  }
  flush() {
    return [];
  }
  element(id, d) {
    const { els, uint } = WebmDemuxer;
    if (id === 0x1549a966) {
      for (const e of els(d)) if (e.id === 0x2ad7b1) this.scale = uint(e.d);
    } else if (id === 0x1654ae6b) {
      this.tracks = {};
      const seen = new Set();
      for (const e of els(d)) if (e.id === 0xae) this.track(e.d, seen);
    } else if (id === 0xe7) this.cluster = uint(d);
    else if (id === 0xa3) this.block(d, null);
    else if (id === 0xa0) {
      let blk = null,
        ref = false;
      for (const e of els(d)) {
        if (e.id === 0xa1) blk = e.d;
        else if (e.id === 0xfb) ref = true;
      }
      if (blk) this.block(blk, !ref);
    }
  }
  track(d, seen) {
    const { els, uint } = WebmDemuxer;
    const t = { w: 0, h: 0, ch: 2, priv: zeros(0) };
    for (const e of els(d)) {
      if (e.id === 0xd7) t.no = uint(e.d);
      else if (e.id === 0x83) t.type = uint(e.d);
      else if (e.id === 0x86) t.codec = String.fromCharCode(...e.d).replace(/\0/g, '');
      else if (e.id === 0x63a2) t.priv = e.d.slice();
      else if (e.id === 0x23e383) t.def = uint(e.d) / 1e9;
      else if (e.id === 0x6d80) {
        for (const x of els(e.d)) if (x.id === 0x6240) for (const y of els(x.d)) if (y.id === 0x5035) throw new DrmError();
      } else if (e.id === 0xe0) {
        for (const x of els(e.d)) {
          if (x.id === 0xb0) t.w = uint(x.d);
          else if (x.id === 0xba) t.h = uint(x.d);
        }
      } else if (e.id === 0xe1) {
        for (const x of els(e.d)) if (x.id === 0x9f) t.ch = uint(x.d);
      }
    }
    const kind = { 1: 'video', 2: 'audio' }[t.type];
    if (!kind || seen.has(kind)) return;
    seen.add(kind);
    if (kind === 'video') {
      if (!['V_VP8', 'V_VP9', 'V_AV1'].includes(t.codec))
        throw new Error(L(`Desteklenmeyen WebM kodeği: ${t.codec}`, `Unsupported WebM codec: ${t.codec}`));
      t.info = { kind, timescale: 90000, entries: t.codec === 'V_AV1' ? [videoEntry('av01', t.w, t.h, box('av1C', t.priv))] : null };
    } else {
      if (t.codec !== 'A_OPUS') throw new Error(L(`Desteklenmeyen WebM kodeği: ${t.codec}`, `Unsupported WebM codec: ${t.codec}`));
      const p = t.priv,
        pre = p[10] | (p[11] << 8);
      const dops = box('dOps', [0, p[9]], u16(pre), [p[15], p[14], p[13], p[12], p[17], p[16], p[18]], p.subarray(19));
      t.info = { kind, timescale: 48000, entries: [audioEntry('Opus', p[9], 48000, dops)], mediaTime: pre };
    }
    this.tracks[t.no] = t;
  }
  block(d, key) {
    const no = WebmDemuxer.vint(d, 0),
      t = this.tracks[no.v];
    if (!t) return;
    const fl = d[no.n + 2];
    if (fl & 6) throw new Error(L('WebM lacing desteklenmiyor', 'WebM lacing is not supported'));
    const sec = ((this.cluster + ((rd16(d, no.n) << 16) >> 16)) * this.scale) / 1e9;
    const data = d.subarray(no.n + 3),
      k = t.type === 2 || (key === null ? !!(fl & 0x80) : key);
    if (!t.info.entries) {
      let profile = 0,
        depth = 8,
        sub = 1;
      if (t.codec === 'V_VP9') {
        profile = ((data[0] >> 5) & 1) | ((data[0] >> 3) & 2);
        if (profile > 1) depth = 10;
        if (profile & 1) sub = 3;
      }
      t.info.entries = [
        videoEntry(
          t.codec === 'V_VP9' ? 'vp09' : 'vp08',
          t.w,
          t.h,
          box('vpcC', [1, 0, 0, 0, profile, 51, (depth << 4) | (sub << 1), 1, 1, 1, 0, 0]),
        ),
      ];
    }
    this.pend.push({ t, sec, data, k });
  }
  drain() {
    const by = new Map(),
      parts = [];
    let o = 0;
    for (const p of this.pend) {
      const ts = p.t.info.timescale;
      if (!by.has(p.t)) by.set(p.t, []);
      const a = by.get(p.t),
        s = { t: Math.round(p.sec * ts), d: 0, c: 0, s: p.data.length, k: p.k, o };
      const l = a[a.length - 1];
      if (l) {
        l.d = s.t - l.t;
        p.t.lastD = l.d;
      }
      a.push(s);
      parts.push(p.data);
      o += p.data.length;
    }
    for (const [t, a] of by) {
      const l = a[a.length - 1];
      l.d = t.lastD || Math.round((t.def || (t.type === 2 ? 0.02 : 1 / 30)) * t.info.timescale);
    }
    return parts.length ? [{ data: cat(parts), runs: [...by].map(([t, samples]) => ({ info: t.info, samples })) }] : [];
  }
}
