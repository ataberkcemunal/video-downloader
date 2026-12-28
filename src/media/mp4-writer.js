import { box, cat, rd16, same, str, u16, u32, u64, zeros } from '../core/bytes.js';
import { L } from '../core/env.js';

const ISO3 =
  'tr:tur en:eng de:deu fr:fra es:spa pt:por it:ita nl:nld pl:pol sv:swe da:dan no:nor nb:nob fi:fin cs:ces sk:slk hu:hun ro:ron id:ind ms:msa vi:vie ru:rus uk:ukr bg:bul hr:hrv sr:srp sl:slv el:ell ar:ara fa:fas he:heb ur:urd hi:hin bn:ben ta:tam te:tel th:tha ja:jpn ko:kor zh:zho az:aze ca:cat et:est lv:lav lt:lit fil:fil';
/** mdhd dil alanı: üç harfli kod, harf başına 5 bit */
export function packLang(lang) {
  const two = (lang || '').toLowerCase().split('-')[0],
    code = two.length === 3 ? two : new RegExp(`\\b${two || '-'}:(\\w{3})`).exec(ISO3)?.[1] || 'und';
  return [...code].reduce((n, c) => (n << 5) | (c.charCodeAt(0) - 0x60), 0);
}
const utf8 = (s) => new TextEncoder().encode(s);
/** Üst üste binen satırları sırayla gösterilecek, boşlukları da dolu parçalara böler (ms). */
export function textSamples(cues, limit) {
  const list = cues
    .map((c) => ({
      from: Math.max(0, Math.round(c.start * 1000)),
      to: Math.min(limit, Math.round(c.end * 1000)),
      text: c.text.replace(/<\/?[a-z][^>]*>|\{\\[^}]*\}/gi, '').trim(),
    }))
    .filter((c) => c.to > c.from && c.text)
    .sort((a, b) => a.from - b.from);
  const cuts = [...new Set([0, ...list.flatMap((c) => [c.from, c.to])])].sort((a, b) => a - b),
    out = [];
  let next = 0,
    on = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    on = on.filter((c) => c.to > cuts[i]);
    while (list[next]?.from <= cuts[i]) on.push(list[next++]);
    out.push({ t: cuts[i], d: cuts[i + 1] - cuts[i], text: on.map((c) => c.text).join('\n') });
  }
  return out;
}

// Örnek: { t: dts, d: süre, c: cts farkı, s: boyut, k: anahtar kare, o: dosya konumu, e: tanım no }
export class Mp4Writer {
  constructor(sink) {
    this.sink = sink;
    this.tracks = new Map();
  }
  async begin() {
    const ftyp = box('ftyp', str('isom'), u32(512), str('isomiso2mp41'));
    this.mdatAt = ftyp.length;
    await this.sink.write(cat([ftyp, u32(1), str('mdat'), u64(16)]));
  }
  async addBatch(key, batch, offsetSec = 0) {
    let base = null;
    for (const { info, samples } of batch.runs) {
      if (!samples.length) continue;
      if (base === null) {
        base = this.sink.pos;
        await this.sink.write(batch.data);
      }
      const id = `${key}:${info.kind}`;
      let tr = this.tracks.get(id);
      if (!tr) this.tracks.set(id, (tr = { ...info, entries: [], samples: [] }));
      const scale = tr.timescale / info.timescale;
      const shift = Math.round(offsetSec * tr.timescale);
      this.insert(
        tr,
        samples.map((s) => ({
          t: Math.round(s.t * scale) + shift,
          d: Math.round(s.d * scale),
          c: Math.round(s.c * scale),
          s: s.s,
          k: s.k,
          o: base + s.o,
          e: this.entry(tr, info.entries[s.e || 0]),
        })),
      );
    }
  }
  entry(tr, bytes) {
    if (tr.lastEntry === bytes) return tr.lastIdx;
    let i = tr.entries.findIndex((e) => same(e, bytes));
    if (i < 0) i = tr.entries.push(bytes) - 1;
    tr.lastEntry = bytes;
    return (tr.lastIdx = i);
  }
  // Yeni gelen aralık eskisini ezer (MSE'de geri sarma ve kalite değişimi böyle davranır).
  insert(tr, ss) {
    const a = tr.samples;
    const last = a[a.length - 1];
    if (!last || ss[0].t >= last.t + last.d / 2) {
      for (const s of ss) a.push(s);
      return;
    }
    const lower = (t) => {
      let l = 0,
        h = a.length;
      while (l < h) {
        const m = (l + h) >> 1;
        if (a[m].t < t) l = m + 1;
        else h = m;
      }
      return l;
    };
    const end = ss[ss.length - 1];
    const lo = lower(ss[0].t - ss[0].d / 2);
    let hi = Math.max(lo, lower(end.t + end.d / 2));
    if (tr.kind === 'video') while (hi < a.length && !a[hi].k) hi++;
    tr.samples = a.slice(0, lo).concat(ss, a.slice(hi));
  }
  /** Açılıp kapanabilen altyazı izi (tx3g) ekler; satırların saati dosyanın başından sayılır. */
  async addText({ cues, lang, name }, no) {
    const av = [...this.tracks.values()].filter((t) => t.kind !== 'text' && t.samples.length),
      from = (t) => t.samples[0].t / t.timescale,
      to = (t) => (t.samples[t.samples.length - 1].t + t.samples[t.samples.length - 1].d) / t.timescale;
    if (!av.length) return false;
    const limit = Math.round((Math.max(...av.map(to)) - Math.min(...av.map(from))) * 1000);
    const list = textSamples(cues, limit);
    if (!list.length) return false;
    const video = av.find((t) => t.kind === 'video'),
      w = video ? rd16(video.entries[0], 32) : 640,
      high = video ? rd16(video.entries[0], 34) : 360,
      h = Math.round(high * 0.2);
    const entry = box(
      'tx3g',
      zeros(6),
      u16(1),
      zeros(4),
      [1, 255], // ortada, altta
      zeros(4),
      cat([zeros(4), u16(h), u16(w)]),
      cat([zeros(4), u16(1), [0, Math.max(12, Math.min(255, Math.round(high * 0.055)))], [255, 255, 255, 255]]),
      box('ftab', u16(1), u16(1), [10], str('Sans-Serif')),
    );
    const parts = [],
      samples = [];
    let o = this.sink.pos;
    for (const x of list) {
      const text = utf8(x.text).subarray(0, 65535),
        b = cat([u16(text.length), text]);
      samples.push({ t: x.t, d: x.d, c: 0, s: b.length, k: true, o, e: 0 });
      parts.push(b);
      o += b.length;
    }
    await this.sink.write(cat(parts));
    this.tracks.set(`text${no}`, {
      kind: 'text',
      timescale: 1000,
      entries: [entry],
      samples,
      lang: packLang(lang),
      tag: lang,
      name,
      off: no > 0,
      dim: [w, h],
      matrix: cat([u32(0x10000), zeros(12), u32(0x10000), zeros(8), u32((high - h) * 65536), u32(0x40000000)]),
    });
    return true;
  }
  /** Dosyanın sonunu ve başlık yamasını hazırlar; yazmaya devam edilebilir. */
  build() {
    const sink = this.sink;
    const tracks = [...this.tracks.values()].filter((t) => {
      if (t.kind === 'video') {
        const i = t.samples.findIndex((s) => s.k);
        t.samples = i < 0 ? [] : t.samples.slice(i);
      }
      return t.samples.length;
    });
    if (!tracks.some((t) => t.kind !== 'text')) throw new Error(L('Kaydedilecek medya verisi bulunamadı', 'No media data found to save'));
    const mdatSize = sink.pos - this.mdatAt;
    for (const t of tracks) {
      const a = t.samples,
        ts = t.timescale;
      let minC = 0;
      for (const s of a) if (s.c < minC) minC = s.c;
      let first = Infinity;
      for (let i = 0; i < Math.min(a.length, 32); i++) first = Math.min(first, a[i].t + a[i].c);
      // Kodlayıcı dolgusu (AAC/Opus priming): özgün düzenleme listesinin attığı baş kısım.
      const trim = Math.max(0, (t.mediaTime || 0) - first);
      t.start = (first + trim - (t.mediaTime || 0)) / ts; // gerçek gösterim başlangıcı
      t.skip = first + trim - minC - a[0].t; // medya içindeki başlangıç
      t.cShift = -minC;
      t.dur = a[a.length - 1].t + a[a.length - 1].d - a[0].t;
    }
    const zero = Math.min(...tracks.filter((t) => t.kind !== 'text').map((t) => t.start));
    for (const t of tracks) if (t.kind === 'text') t.start = zero;
    const MS = 1000;
    let total = 0;
    const traks = tracks.map((t, i) => {
      const delay = Math.round((t.start - zero) * MS);
      const len = Math.round((t.dur / t.timescale) * MS);
      total = Math.max(total, delay + len);
      return this.trak(t, i + 1, delay, len);
    });
    const matrix = cat([u32(0x10000), zeros(12), u32(0x10000), zeros(12), u32(0x40000000)]);
    const mvhd = box(
      'mvhd',
      zeros(12),
      u32(MS),
      u32(total),
      u32(0x10000),
      u16(0x100),
      zeros(10),
      matrix,
      zeros(24),
      u32(tracks.length + 1),
    );
    return {
      tracks,
      duration: total / MS,
      moov: box('moov', mvhd, ...traks),
      at: this.mdatAt + 8,
      patch: new Uint8Array(u64(mdatSize)),
    };
  }
  async finish() {
    const { tracks, duration, moov, at, patch } = this.build();
    await this.sink.write(moov);
    await this.sink.patch(at, patch);
    return { tracks, duration };
  }
  trak(t, id, delay, len) {
    const a = t.samples,
      n = a.length,
      video = t.kind === 'video',
      text = t.kind === 'text';
    const runs = (vals) => {
      const r = [];
      for (const v of vals) {
        const l = r[r.length - 1];
        if (l && l[1] === v) l[0]++;
        else r.push([1, v]);
      }
      return r;
    };
    const table = (rows, w) => {
      const out = new Uint8Array(rows.length * w * 4);
      const dv = new DataView(out.buffer);
      let p = 0;
      for (const r of rows)
        for (let i = 0; i < w; i++) {
          dv.setUint32(p, r[i] >>> 0);
          p += 4;
        }
      return out;
    };
    const stts = runs(a.map((s, i) => (i + 1 < n ? Math.max(0, a[i + 1].t - s.t) : s.d)));
    const ctts = a.some((s) => s.c + t.cShift) ? runs(a.map((s) => s.c + t.cShift)) : null;
    const syncs = video && a.some((s) => !s.k) ? a.flatMap((s, i) => (s.k ? [[i + 1]] : [])) : null;
    const chunks = [];
    for (let i = 0; i < n; i++) {
      const c = chunks[chunks.length - 1],
        p = a[i - 1];
      if (c && c.n < 500 && p.o + p.s === a[i].o && p.e === a[i].e) c.n++;
      else chunks.push({ o: a[i].o, n: 1, e: a[i].e });
    }
    const stsc = [];
    chunks.forEach((c, i) => {
      const l = stsc[stsc.length - 1];
      if (!l || l[1] !== c.n || l[2] !== c.e + 1) stsc.push([i + 1, c.n, c.e + 1]);
    });
    const big = chunks[chunks.length - 1].o > 0xffffffff || chunks.some((c) => c.o > 0xffffffff);
    const stco = big
      ? box(
          'co64',
          zeros(4),
          u32(chunks.length),
          table(
            chunks.map((c) => [Math.floor(c.o / 4294967296), c.o % 4294967296]),
            2,
          ),
        )
      : box(
          'stco',
          zeros(4),
          u32(chunks.length),
          table(
            chunks.map((c) => [c.o]),
            1,
          ),
        );
    const stbl = box(
      'stbl',
      box('stsd', zeros(4), u32(t.entries.length), ...t.entries),
      box('stts', zeros(4), u32(stts.length), table(stts, 2)),
      ...(ctts ? [box('ctts', zeros(4), u32(ctts.length), table(ctts, 2))] : []),
      ...(syncs ? [box('stss', zeros(4), u32(syncs.length), table(syncs, 1))] : []),
      box('stsc', zeros(4), u32(stsc.length), table(stsc, 3)),
      box(
        'stsz',
        zeros(8),
        u32(n),
        table(
          a.map((s) => [s.s]),
          1,
        ),
      ),
      stco,
    );
    const dim = video ? [rd16(t.entries[0], 32), rd16(t.entries[0], 34)] : t.dim || [0, 0];
    const matrix = t.matrix || cat([u32(0x10000), zeros(12), u32(0x10000), zeros(12), u32(0x40000000)]);
    const tkhd = box(
      'tkhd',
      u32(t.off ? 6 : 7), // altyazılardan yalnızca ilki açık başlar
      zeros(8),
      u32(id),
      zeros(4),
      u32(delay + len),
      zeros(10),
      u16(text ? 2 : 0),
      u16(video || text ? 0 : 0x100),
      zeros(2),
      matrix,
      u16(dim[0]),
      zeros(2),
      u16(dim[1]),
      zeros(2),
    );
    const edits = [];
    if (delay > 0) edits.push(cat([u32(delay), u32(0xffffffff), u32(0x10000)]));
    edits.push(cat([u32(len), u32(Math.max(0, t.skip)), u32(0x10000)]));
    const mdhd = box('mdhd', [1, 0, 0, 0], zeros(16), u32(t.timescale), u64(t.dur), u16(t.lang || 0x55c4), zeros(2));
    const hdlr = box(
      'hdlr',
      zeros(8),
      str(video ? 'vide' : text ? 'sbtl' : 'soun'),
      zeros(12),
      str(video ? 'Video\0' : text ? 'Subtitle\0' : 'Audio\0'),
    );
    const dinf = box('dinf', box('dref', zeros(4), u32(1), box('url ', u32(1))));
    const minf = box('minf', video ? box('vmhd', u32(1), zeros(8)) : text ? box('nmhd', zeros(4)) : box('smhd', zeros(8)), dinf, stbl);
    return box(
      'trak',
      tkhd,
      box('edts', box('elst', zeros(4), u32(edits.length), ...edits)),
      box('mdia', mdhd, ...(t.tag ? [box('elng', zeros(4), str(`${t.tag}\0`))] : []), hdlr, minf),
      ...(t.name ? [box('udta', box('name', utf8(t.name)))] : []),
    );
  }
}

export const videoEntry = (type, w, h, ...config) =>
  box(
    type,
    zeros(6),
    u16(1),
    zeros(16),
    u16(w),
    u16(h),
    u32(0x480000),
    u32(0x480000),
    zeros(4),
    u16(1),
    zeros(32),
    u16(24),
    [255, 255],
    ...config,
  );
export const audioEntry = (type, ch, rate, ...config) =>
  box(type, zeros(6), u16(1), zeros(8), u16(ch), u16(16), zeros(4), u16(rate > 65535 ? 0 : rate), zeros(2), ...config);
