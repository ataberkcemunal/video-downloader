import { cat, rd16, rd32, rd64, tag4 } from '../core/bytes.js';
import { L } from '../core/env.js';
import { DrmError } from '../core/util.js';

// Hepsi push(bayt) → [{ data, runs: [{ info, samples }] }] döndürür.

/** Parça parça gelen veriyi, istenen uzunluk dolana kadar biriktirir. */
export class ByteQueue {
  constructor() {
    this.parts = [];
    this.size = 0;
    this.need = 0;
  }
  push(u8) {
    if (u8.length) {
      this.parts.push(u8);
      this.size += u8.length;
    }
  }
  view() {
    if (this.parts.length !== 1) this.parts = [cat(this.parts)];
    return this.parts[0];
  }
  take(n) {
    const b = this.view();
    this.parts = n < b.length ? [b.subarray(n)] : [];
    this.size -= n;
    return b.subarray(0, n);
  }
  clear() {
    this.parts = [];
    this.size = 0;
    this.need = 0;
  }
}

export function* boxes(b, from = 0, to = b.length) {
  while (from + 8 <= to) {
    let size = rd32(b, from),
      hdr = 8;
    if (size === 1) {
      size = rd64(b, from + 8);
      hdr = 16;
    } else if (size === 0) size = to - from;
    if (size < hdr || from + size > to) return;
    yield { type: tag4(b, from + 4), at: from, from: from + hdr, to: from + size };
    from += size;
  }
}
const child = (b, p, type) => {
  for (const x of boxes(b, p.from, p.to)) if (x.type === type) return x;
  return null;
};

export class Mp4Demuxer {
  /** @param {Record<string, string>} kinds Okunacak iz türleri: hdlr → tür */
  constructor(kinds = { vide: 'video', soun: 'audio' }) {
    this.kinds = kinds;
    this.q = new ByteQueue();
    this.tracks = new Map();
    this.next = {};
  }
  reset() {
    this.q.clear();
    this.runs = null;
  }
  push(u8) {
    const q = this.q,
      out = [];
    q.push(u8);
    while (q.size >= 8 && q.size >= q.need) {
      const b = q.view();
      let size = rd32(b, 0),
        hdr = 8;
      const type = tag4(b, 4);
      if (!/^[\w \-©]{4}$/.test(type)) throw new Error(L('MP4 verisi bozuk', 'The MP4 data is corrupted'));
      if (size === 1) {
        if (q.size < 16) {
          q.need = 16;
          break;
        }
        size = rd64(b, 8);
        hdr = 16;
      }
      if (size < hdr) throw new Error(L('MP4 kutu boyutu geçersiz', 'Invalid MP4 box size'));
      if (type === 'mdat' && !this.runs) throw new Error(L('Parçalı olmayan MP4', 'The MP4 is not fragmented'));
      if (q.size < size) {
        q.need = size;
        break;
      }
      q.need = 0;
      const raw = q.take(size);
      if (type === 'moov') this.moov(raw);
      else if (type === 'moof') {
        this.runs = this.moof(raw);
        this.cursor = size;
      } else {
        if (type === 'mdat') {
          const batch = this.mdat(raw.subarray(hdr), this.cursor + hdr);
          if (batch) out.push(batch);
        }
        this.cursor += size;
      }
    }
    return out;
  }
  flush() {
    return [];
  }
  moov(b) {
    this.tracks.clear();
    const root = { from: 8, to: b.length };
    const trex = {};
    const mvex = child(b, root, 'mvex');
    if (mvex)
      for (const x of boxes(b, mvex.from, mvex.to))
        if (x.type === 'trex')
          trex[rd32(b, x.from + 4)] = {
            desc: rd32(b, x.from + 8),
            dur: rd32(b, x.from + 12),
            size: rd32(b, x.from + 16),
            flags: rd32(b, x.from + 20),
          };
    const seen = new Set();
    for (const trak of boxes(b, root.from, root.to)) {
      if (trak.type !== 'trak') continue;
      const tk = child(b, trak, 'tkhd'),
        mdia = child(b, trak, 'mdia');
      const md = child(b, mdia, 'mdhd'),
        hd = child(b, mdia, 'hdlr');
      const kind = this.kinds[tag4(b, hd.from + 8)];
      if (!kind || seen.has(kind)) continue;
      seen.add(kind);
      const v1 = b[tk.from] === 1,
        m1 = b[md.from] === 1;
      const id = rd32(b, tk.from + (v1 ? 20 : 12));
      const mat = tk.from + (v1 ? 52 : 40);
      const stsd = child(b, child(b, child(b, mdia, 'minf'), 'stbl'), 'stsd');
      const entries = [];
      for (const e of boxes(b, stsd.from + 8, stsd.to)) {
        if (/^enc[vat]$/.test(e.type)) throw new DrmError();
        entries.push(b.slice(e.at, e.to));
      }
      let mediaTime = 0;
      const edts = child(b, trak, 'edts'),
        elst = edts && child(b, edts, 'elst');
      if (elst) {
        const w = b[elst.from] === 1,
          n = rd32(b, elst.from + 4);
        for (let i = 0; i < n; i++) {
          const p = elst.from + 8 + i * (w ? 20 : 12);
          const mt = w ? rd64(b, p + 8) : rd32(b, p + 4);
          if (mt < 0xffffffff) {
            mediaTime = mt;
            break;
          }
        }
      }
      this.tracks.set(id, {
        trex: trex[id] || { desc: 1, dur: 0, size: 0, flags: 0 },
        info: {
          kind,
          timescale: rd32(b, md.from + (m1 ? 20 : 12)),
          lang: rd16(b, md.from + (m1 ? 32 : 20)),
          entries,
          mediaTime,
          matrix: b.slice(mat, mat + 36),
        },
      });
    }
  }
  moof(b) {
    const res = [];
    let prevEnd = 0,
      abs = false;
    for (const traf of boxes(b, 8)) {
      if (traf.type !== 'traf') continue;
      const h = child(b, traf, 'tfhd');
      const fl = rd32(b, h.from) & 0xffffff,
        id = rd32(b, h.from + 4);
      const tr = this.tracks.get(id);
      let p = h.from + 8,
        base = prevEnd;
      const def = { ...(tr ? tr.trex : { desc: 1, dur: 0, size: 0, flags: 0 }) };
      if (fl & 1) {
        base = rd64(b, p);
        p += 8;
        abs = true;
      } else if (fl & 0x20000) base = 0;
      if (fl & 2) {
        def.desc = rd32(b, p);
        p += 4;
      }
      if (fl & 8) {
        def.dur = rd32(b, p);
        p += 4;
      }
      if (fl & 16) {
        def.size = rd32(b, p);
        p += 4;
      }
      if (fl & 32) def.flags = rd32(b, p);
      const td = child(b, traf, 'tfdt');
      let t = td ? (b[td.from] === 1 ? rd64(b, td.from + 4) : rd32(b, td.from + 4)) : this.next[id] || 0;
      const samples = [];
      let o = base;
      for (const r of boxes(b, traf.from, traf.to)) {
        if (r.type !== 'trun') continue;
        const f = rd32(b, r.from) & 0xffffff,
          n = rd32(b, r.from + 4);
        let q = r.from + 8,
          first = null;
        if (f & 1) {
          o = base + (rd32(b, q) | 0);
          q += 4;
        }
        if (f & 4) {
          first = rd32(b, q);
          q += 4;
        }
        if (n > 1e6) throw new Error(L('MP4 verisi bozuk', 'The MP4 data is corrupted'));
        for (let i = 0; i < n; i++) {
          const s = { t, d: def.dur, c: 0, s: def.size, k: true, o, e: Math.max(0, def.desc - 1) };
          let flags = i === 0 && first !== null ? first : def.flags;
          if (f & 0x100) {
            s.d = rd32(b, q);
            q += 4;
          }
          if (f & 0x200) {
            s.s = rd32(b, q);
            q += 4;
          }
          if (f & 0x400) {
            flags = rd32(b, q);
            q += 4;
          }
          if (f & 0x800) {
            s.c = rd32(b, q) | 0;
            q += 4;
          }
          if (tr && tr.info.kind === 'video') s.k = !(flags & 0x10000);
          samples.push(s);
          t += s.d;
          o += s.s;
        }
      }
      prevEnd = o;
      this.next[id] = t;
      if (tr) res.push({ info: tr.info, samples });
    }
    this.abs = abs;
    return res;
  }
  mdat(data, at) {
    // Mutlak konum kullanan dosyalarda ilk örnek mdat başına denk gelir.
    if (this.abs) {
      at = Math.min(...this.runs.flatMap((r) => (r.samples.length ? [r.samples[0].o] : [])));
      this.abs = false;
    }
    const runs = this.runs
      .map(({ info, samples }) => ({
        info: { ...info, entries: info.entries },
        samples: samples.filter((s) => s.o >= at && s.o + s.s <= at + data.length).map((s) => ({ ...s, o: s.o - at })),
      }))
      .filter((r) => r.samples.length);
    return runs.length ? { data, runs } : null;
  }
}
