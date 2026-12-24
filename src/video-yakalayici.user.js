// ==UserScript==
// @name         Video Yakalayıcı
// @name:en      Video Downloader
// @namespace    video-yakalayici
// @version      1.4.2
// @description  Finds videos on any page (MP4, WebM, HLS, DASH, MSE) and downloads them as a single file, merging audio and video in the browser.
// @description:tr Sayfadaki videoları (MP4, WebM, HLS/m3u8, DASH/mpd, MSE/blob) yakalar; ses ve görüntüyü birleştirip tek dosya olarak indirir.
// @icon         data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2048%2048'%3E%3Crect%20width='48'%20height='48'%20rx='13'%20fill='%2314171c'/%3E%3Cg%20fill='none'%20stroke='%235fe3b3'%20stroke-width='3.4'%20stroke-linecap='round'%20stroke-linejoin='round'%3E%3Cpath%20d='M24%2010v18M16.5%2021l7.5%207.5%207.5-7.5'/%3E%3Cpath%20stroke='%23f4f6f8'%20d='M11.5%2030v2.5a5.5%205.5%200%200%200%205.5%205.5h14a5.5%205.5%200%200%200%205.5-5.5V30'/%3E%3C/g%3E%3C/svg%3E
// @homepageURL  https://github.com/ataberkcemunal/video-downloader
// @supportURL   https://github.com/ataberkcemunal/video-downloader/issues
// @updateURL    https://raw.githubusercontent.com/ataberkcemunal/video-downloader/main/src/video-yakalayici.user.js
// @downloadURL  https://raw.githubusercontent.com/ataberkcemunal/video-downloader/main/src/video-yakalayici.user.js
// @match        http://*/*
// @match        https://*/*
// @run-at       document-start
// @sandbox      raw
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_download
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @connect      *
// ==/UserScript==

(() => {
  'use strict';

  const W = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
  if (!(W.document instanceof W.Document) || W.document.contentType === 'application/xml') return;
  const IS_TOP = W === W.top;
  const HOST = location.hostname;
  const TURKISH = /^tr\b/i.test(navigator.language);
  const L = (tr, en) => (TURKISH ? tr : en);

  // Sayfa bu işlevleri sonradan değiştirebilir; özgün hâllerini baştan sakla.
  const nativeFetch = W.fetch.bind(W);
  const nativeCreateURL = W.URL.createObjectURL.bind(W.URL);
  const nativeRevokeURL = W.URL.revokeObjectURL.bind(W.URL);

  // ───────────────────────────── Ayarlar ─────────────────────────────
  const DEFAULTS = { threads: 6, askWhere: false, mse: true, mseLimitMB: 1024, disabled: [] };
  const settings = { ...DEFAULTS, ...GM_getValue('settings', {}) };
  const saveSettings = () => GM_setValue('settings', settings);

  if (IS_TOP) {
    const off = settings.disabled.includes(HOST);
    GM_registerMenuCommand(off ? L(`✅ ${HOST} için etkinleştir`, `✅ Enable on ${HOST}`) : L(`🚫 ${HOST} için kapat`, `🚫 Disable on ${HOST}`), () => {
      settings.disabled = off ? settings.disabled.filter((h) => h !== HOST) : [...settings.disabled, HOST];
      saveSettings();
      location.reload();
    });
    if (!off) GM_registerMenuCommand(L('🎬 Video panelini aç', '🎬 Open video panel'), () => ui.openPanel());
  }
  if (settings.disabled.includes(HOST)) return;

  // ───────────────────────────── Yardımcılar ─────────────────────────────
  class DrmError extends Error {
    constructor() { super(L('Bu video DRM korumalı; indirilemez.', 'This video is DRM-protected and can’t be downloaded.')); }
  }
  class AbortedError extends Error {
    constructor() { super(L('İptal edildi', 'Canceled')); }
  }
  class HttpError extends Error {
    constructor(status) { super(status ? L(`Sunucu HTTP ${status} döndürdü`, `The server returned HTTP ${status}`) : L('Ağ hatası', 'Network error')); this.status = status; }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const absUrl = (u, base) => { try { return new URL(u, base || document.baseURI).href; } catch { return null; } };
  const isHttp = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);
  const originOf = (u) => { try { return new URL(u).origin; } catch { return ''; } };
  const extOf = (u) => { try { return (/\.([a-z0-9]{2,5})$/i.exec(new URL(u).pathname) || [])[1]?.toLowerCase() || ''; } catch { return ''; } };
  const siteOf = (h) => h.split('.').slice(-2).join('.');
  const fmtSize = (n) => {
    if (!n) return '';
    const u = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    while (n >= 1024 && i < 3) { n /= 1024; i++; }
    return `${n.toFixed(i && n < 100 ? 1 : 0)} ${u[i]}`;
  };
  const fmtTime = (s) => {
    if (!isFinite(s) || s < 0) return '';
    s = Math.round(s);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
  };
  const safeName = (s) => {
    const clean = (s || '').replace(/[\\/:*?"<>|\u0000-\u001f\u200b-\u200f\u202a-\u202e]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '');
    return [...clean].slice(0, 120).join('').trim() || 'video';
  };

  // ───────────────────────────── Bayt araçları ─────────────────────────────
  const u16 = (n) => [(n >>> 8) & 255, n & 255];
  const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const u64 = (n) => [...u32(Math.floor(n / 4294967296)), ...u32(n % 4294967296)];
  const str = (s) => [...s].map((c) => c.charCodeAt(0));
  const rd16 = (b, o) => (b[o] << 8) | b[o + 1];
  const rd32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const rd64 = (b, o) => rd32(b, o) * 4294967296 + rd32(b, o + 4);
  const tag4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  const toU8 = (d) => (ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d));
  const cat = (parts) => {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    n = 0;
    for (const p of parts) { out.set(p, n); n += p.length; }
    return out;
  };
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const box = (type, ...parts) => {
    const body = cat(parts);
    return cat([u32(body.length + 8), str(type), body]);
  };
  const zeros = (n) => new Uint8Array(n);

  // ───────────────────────────── Çıktı hedefleri ─────────────────────────────
  // Bellek hedefi: parçaları Blob'a çevirir; Chrome büyük Blob'ları diske taşır.
  class BlobSink {
    constructor() { this.head = null; this.blobs = []; this.pend = []; this.pendSize = 0; this.pos = 0; }
    async write(u8) {
      if (!this.head) this.head = u8.slice();
      else {
        this.pend.push(u8);
        this.pendSize += u8.length;
        if (this.pendSize > 16 << 20) this.flush();
      }
      this.pos += u8.length;
    }
    flush() { if (this.pend.length) this.blobs.push(new Blob(this.pend)); this.pend = []; this.pendSize = 0; }
    async patch(pos, u8) { this.head.set(u8, pos); } // Yalnızca ilk yazılan blok yamanır.
    async close(name, mime) {
      this.flush();
      saveBlob(new Blob([this.head || zeros(0), ...this.blobs], { type: mime }), name);
    }
    async abort() { this.blobs = []; this.pend = []; }
  }
  // Disk hedefi: kullanıcının seçtiği dosyaya akıtır, bellek kullanmaz.
  class FileSink {
    static async pick(name) {
      const ext = name.split('.').pop();
      const handle = await W.showSaveFilePicker({ suggestedName: name, types: [{ description: L('Medya', 'Media'), accept: { [mimeOf(ext)]: [`.${ext}`] } }] });
      const s = new FileSink();
      s.w = await handle.createWritable();
      s.pos = 0;
      return s;
    }
    async write(u8) { await this.w.write(u8); this.pos += u8.length; }
    async patch(pos, u8) { await this.w.write({ type: 'write', position: pos, data: u8 }); }
    async close() { await this.w.close(); }
    async abort() { try { await this.w.abort(); } catch { /* zaten kapalı */ } }
  }
  const mimeOf = (ext) => ({ mp4: 'video/mp4', webm: 'video/webm', ts: 'video/mp2t', m4a: 'audio/mp4', mp3: 'audio/mpeg', aac: 'audio/aac', mkv: 'video/x-matroska', mov: 'video/quicktime' }[ext] || 'application/octet-stream');
  function saveBlob(blob, name) {
    const url = nativeCreateURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.documentElement.append(a);
    a.click();
    a.remove();
    setTimeout(() => nativeRevokeURL(url), 120000);
  }

  // ───────────────────────────── MP4 yazıcı ─────────────────────────────
  // Örnek: { t: dts, d: süre, c: cts farkı, s: boyut, k: anahtar kare, o: dosya konumu, e: tanım no }
  class Mp4Writer {
    constructor(sink) { this.sink = sink; this.tracks = new Map(); }
    async begin() {
      const ftyp = box('ftyp', str('isom'), u32(512), str('isomiso2mp41'));
      this.mdatAt = ftyp.length;
      await this.sink.write(cat([ftyp, u32(1), str('mdat'), u64(16)]));
    }
    async addBatch(key, batch, offsetSec = 0) {
      let base = null;
      for (const { info, samples } of batch.runs) {
        if (!samples.length) continue;
        if (base === null) { base = this.sink.pos; await this.sink.write(batch.data); }
        const id = `${key}:${info.kind}`;
        let tr = this.tracks.get(id);
        if (!tr) this.tracks.set(id, (tr = { ...info, entries: [], samples: [] }));
        const scale = tr.timescale / info.timescale;
        const shift = Math.round(offsetSec * tr.timescale);
        this.insert(tr, samples.map((s) => ({
          t: Math.round(s.t * scale) + shift, d: Math.round(s.d * scale), c: Math.round(s.c * scale),
          s: s.s, k: s.k, o: base + s.o, e: this.entry(tr, info.entries[s.e || 0]),
        })));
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
      if (!last || ss[0].t >= last.t + last.d / 2) { for (const s of ss) a.push(s); return; }
      const lower = (t) => { let l = 0, h = a.length; while (l < h) { const m = (l + h) >> 1; if (a[m].t < t) l = m + 1; else h = m; } return l; };
      const end = ss[ss.length - 1];
      const lo = lower(ss[0].t - ss[0].d / 2);
      let hi = Math.max(lo, lower(end.t + end.d / 2));
      if (tr.kind === 'video') while (hi < a.length && !a[hi].k) hi++;
      tr.samples = a.slice(0, lo).concat(ss, a.slice(hi));
    }
    async finish() {
      const sink = this.sink;
      const tracks = [...this.tracks.values()].filter((t) => {
        if (t.kind === 'video') { const i = t.samples.findIndex((s) => s.k); t.samples = i < 0 ? [] : t.samples.slice(i); }
        return t.samples.length;
      });
      if (!tracks.length) throw new Error(L('Kaydedilecek medya verisi bulunamadı', 'No media data found to save'));
      const mdatSize = sink.pos - this.mdatAt;
      for (const t of tracks) {
        const a = t.samples, ts = t.timescale;
        let minC = 0;
        for (const s of a) if (s.c < minC) minC = s.c;
        let first = Infinity;
        for (let i = 0; i < Math.min(a.length, 32); i++) first = Math.min(first, a[i].t + a[i].c);
        // Kodlayıcı dolgusu (AAC/Opus priming): özgün düzenleme listesinin attığı baş kısım.
        const trim = Math.max(0, (t.mediaTime || 0) - first);
        t.start = (first + trim - (t.mediaTime || 0)) / ts;     // gerçek gösterim başlangıcı
        t.skip = first + trim - minC - a[0].t;                  // medya içindeki başlangıç
        t.cShift = -minC;
        t.dur = a[a.length - 1].t + a[a.length - 1].d - a[0].t;
      }
      const zero = Math.min(...tracks.map((t) => t.start));
      const MS = 1000;
      let total = 0;
      const traks = tracks.map((t, i) => {
        const delay = Math.round((t.start - zero) * MS);
        const len = Math.round((t.dur / t.timescale) * MS);
        total = Math.max(total, delay + len);
        return this.trak(t, i + 1, delay, len);
      });
      const matrix = cat([u32(0x10000), zeros(12), u32(0x10000), zeros(12), u32(0x40000000)]);
      const mvhd = box('mvhd', zeros(12), u32(MS), u32(total), u32(0x10000), u16(0x100), zeros(10), matrix, zeros(24), u32(tracks.length + 1));
      await sink.write(box('moov', mvhd, ...traks));
      await sink.patch(this.mdatAt + 8, new Uint8Array(u64(mdatSize)));
      return { tracks, duration: total / MS };
    }
    trak(t, id, delay, len) {
      const a = t.samples, n = a.length, video = t.kind === 'video';
      const runs = (vals) => { const r = []; for (const v of vals) { const l = r[r.length - 1]; if (l && l[1] === v) l[0]++; else r.push([1, v]); } return r; };
      const table = (rows, w) => { const out = new Uint8Array(rows.length * w * 4); const dv = new DataView(out.buffer); let p = 0; for (const r of rows) for (let i = 0; i < w; i++) { dv.setUint32(p, r[i] >>> 0); p += 4; } return out; };
      const stts = runs(a.map((s, i) => (i + 1 < n ? Math.max(0, a[i + 1].t - s.t) : s.d)));
      const ctts = a.some((s) => s.c + t.cShift) ? runs(a.map((s) => s.c + t.cShift)) : null;
      const syncs = video && a.some((s) => !s.k) ? a.flatMap((s, i) => (s.k ? [[i + 1]] : [])) : null;
      const chunks = [];
      for (let i = 0; i < n; i++) {
        const c = chunks[chunks.length - 1], p = a[i - 1];
        if (c && c.n < 500 && p.o + p.s === a[i].o && p.e === a[i].e) c.n++;
        else chunks.push({ o: a[i].o, n: 1, e: a[i].e });
      }
      const stsc = [];
      chunks.forEach((c, i) => { const l = stsc[stsc.length - 1]; if (!l || l[1] !== c.n || l[2] !== c.e + 1) stsc.push([i + 1, c.n, c.e + 1]); });
      const big = chunks[chunks.length - 1].o > 0xffffffff || chunks.some((c) => c.o > 0xffffffff);
      const stco = big ? box('co64', zeros(4), u32(chunks.length), table(chunks.map((c) => [Math.floor(c.o / 4294967296), c.o % 4294967296]), 2))
        : box('stco', zeros(4), u32(chunks.length), table(chunks.map((c) => [c.o]), 1));
      const stbl = box('stbl',
        box('stsd', zeros(4), u32(t.entries.length), ...t.entries),
        box('stts', zeros(4), u32(stts.length), table(stts, 2)),
        ...(ctts ? [box('ctts', zeros(4), u32(ctts.length), table(ctts, 2))] : []),
        ...(syncs ? [box('stss', zeros(4), u32(syncs.length), table(syncs, 1))] : []),
        box('stsc', zeros(4), u32(stsc.length), table(stsc, 3)),
        box('stsz', zeros(8), u32(n), table(a.map((s) => [s.s]), 1)), stco);
      const dim = video ? [rd16(t.entries[0], 32), rd16(t.entries[0], 34)] : [0, 0];
      const matrix = t.matrix || cat([u32(0x10000), zeros(12), u32(0x10000), zeros(12), u32(0x40000000)]);
      const tkhd = box('tkhd', u32(7), zeros(8), u32(id), zeros(4), u32(delay + len), zeros(12), u16(video ? 0 : 0x100), zeros(2), matrix, u16(dim[0]), zeros(2), u16(dim[1]), zeros(2));
      const edits = [];
      if (delay > 0) edits.push(cat([u32(delay), u32(0xffffffff), u32(0x10000)]));
      edits.push(cat([u32(len), u32(Math.max(0, t.skip)), u32(0x10000)]));
      const mdhd = box('mdhd', [1, 0, 0, 0], zeros(16), u32(t.timescale), u64(t.dur), u16(t.lang || 0x55c4), zeros(2));
      const hdlr = box('hdlr', zeros(8), str(video ? 'vide' : 'soun'), zeros(12), str(video ? 'Video\0' : 'Audio\0'));
      const dinf = box('dinf', box('dref', zeros(4), u32(1), box('url ', u32(1))));
      const minf = box('minf', video ? box('vmhd', u32(1), zeros(8)) : box('smhd', zeros(8)), dinf, stbl);
      return box('trak', tkhd, box('edts', box('elst', zeros(4), u32(edits.length), ...edits)), box('mdia', mdhd, hdlr, minf));
    }
  }

  const videoEntry = (type, w, h, ...config) => box(type, zeros(6), u16(1), zeros(16), u16(w), u16(h), u32(0x480000), u32(0x480000), zeros(4), u16(1), zeros(32), u16(24), [255, 255], ...config);
  const audioEntry = (type, ch, rate, ...config) => box(type, zeros(6), u16(1), zeros(8), u16(ch), u16(16), zeros(4), u16(rate > 65535 ? 0 : rate), zeros(2), ...config);

  // ───────────────────────────── Ayrıştırıcılar ─────────────────────────────
  // Hepsi push(bayt) → [{ data, runs: [{ info, samples }] }] döndürür.

  /** Parça parça gelen veriyi, istenen uzunluk dolana kadar biriktirir. */
  class ByteQueue {
    constructor() { this.parts = []; this.size = 0; this.need = 0; }
    push(u8) { if (u8.length) { this.parts.push(u8); this.size += u8.length; } }
    view() { if (this.parts.length !== 1) this.parts = [cat(this.parts)]; return this.parts[0]; }
    take(n) { const b = this.view(); this.parts = n < b.length ? [b.subarray(n)] : []; this.size -= n; return b.subarray(0, n); }
    clear() { this.parts = []; this.size = 0; this.need = 0; }
  }

  function* boxes(b, from = 0, to = b.length) {
    while (from + 8 <= to) {
      let size = rd32(b, from), hdr = 8;
      if (size === 1) { size = rd64(b, from + 8); hdr = 16; } else if (size === 0) size = to - from;
      if (size < hdr || from + size > to) return;
      yield { type: tag4(b, from + 4), at: from, from: from + hdr, to: from + size };
      from += size;
    }
  }
  const child = (b, p, type) => { for (const x of boxes(b, p.from, p.to)) if (x.type === type) return x; return null; };

  class Mp4Demuxer {
    constructor() { this.q = new ByteQueue(); this.tracks = new Map(); this.next = {}; }
    reset() { this.q.clear(); this.runs = null; }
    push(u8) {
      const q = this.q, out = [];
      q.push(u8);
      while (q.size >= 8 && q.size >= q.need) {
        const b = q.view();
        let size = rd32(b, 0), hdr = 8;
        const type = tag4(b, 4);
        if (!/^[\w \-©]{4}$/.test(type)) throw new Error(L('MP4 verisi bozuk', 'The MP4 data is corrupted'));
        if (size === 1) { if (q.size < 16) { q.need = 16; break; } size = rd64(b, 8); hdr = 16; }
        if (size < hdr) throw new Error(L('MP4 kutu boyutu geçersiz', 'Invalid MP4 box size'));
        if (type === 'mdat' && !this.runs) throw new Error(L('Parçalı olmayan MP4', 'The MP4 is not fragmented'));
        if (q.size < size) { q.need = size; break; }
        q.need = 0;
        const raw = q.take(size);
        if (type === 'moov') this.moov(raw);
        else if (type === 'moof') { this.runs = this.moof(raw); this.cursor = size; }
        else {
          if (type === 'mdat') { const batch = this.mdat(raw.subarray(hdr), this.cursor + hdr); if (batch) out.push(batch); }
          this.cursor += size;
        }
      }
      return out;
    }
    flush() { return []; }
    moov(b) {
      this.tracks.clear();
      const root = { from: 8, to: b.length };
      const trex = {};
      const mvex = child(b, root, 'mvex');
      if (mvex) for (const x of boxes(b, mvex.from, mvex.to)) if (x.type === 'trex') trex[rd32(b, x.from + 4)] = { desc: rd32(b, x.from + 8), dur: rd32(b, x.from + 12), size: rd32(b, x.from + 16), flags: rd32(b, x.from + 20) };
      const seen = new Set();
      for (const trak of boxes(b, root.from, root.to)) {
        if (trak.type !== 'trak') continue;
        const tk = child(b, trak, 'tkhd'), mdia = child(b, trak, 'mdia');
        const md = child(b, mdia, 'mdhd'), hd = child(b, mdia, 'hdlr');
        const kind = { vide: 'video', soun: 'audio' }[tag4(b, hd.from + 8)];
        if (!kind || seen.has(kind)) continue;
        seen.add(kind);
        const v1 = b[tk.from] === 1, m1 = b[md.from] === 1;
        const id = rd32(b, tk.from + (v1 ? 20 : 12));
        const mat = tk.from + (v1 ? 52 : 40);
        const stsd = child(b, child(b, child(b, mdia, 'minf'), 'stbl'), 'stsd');
        const entries = [];
        for (const e of boxes(b, stsd.from + 8, stsd.to)) {
          if (e.type === 'encv' || e.type === 'enca') throw new DrmError();
          entries.push(b.slice(e.at, e.to));
        }
        let mediaTime = 0;
        const edts = child(b, trak, 'edts'), elst = edts && child(b, edts, 'elst');
        if (elst) {
          const w = b[elst.from] === 1, n = rd32(b, elst.from + 4);
          for (let i = 0; i < n; i++) {
            const p = elst.from + 8 + i * (w ? 20 : 12);
            const mt = w ? rd64(b, p + 8) : rd32(b, p + 4);
            if (mt < 0xffffffff) { mediaTime = mt; break; }
          }
        }
        this.tracks.set(id, { trex: trex[id] || { desc: 1, dur: 0, size: 0, flags: 0 }, info: { kind, timescale: rd32(b, md.from + (m1 ? 20 : 12)), lang: rd16(b, md.from + (m1 ? 32 : 20)), entries, mediaTime, matrix: b.slice(mat, mat + 36) } });
      }
    }
    moof(b) {
      const res = [];
      let prevEnd = 0, abs = false;
      for (const traf of boxes(b, 8)) {
        if (traf.type !== 'traf') continue;
        const h = child(b, traf, 'tfhd');
        const fl = rd32(b, h.from) & 0xffffff, id = rd32(b, h.from + 4);
        const tr = this.tracks.get(id);
        let p = h.from + 8, base = prevEnd;
        const def = { ...(tr ? tr.trex : { desc: 1, dur: 0, size: 0, flags: 0 }) };
        if (fl & 1) { base = rd64(b, p); p += 8; abs = true; } else if (fl & 0x20000) base = 0;
        if (fl & 2) { def.desc = rd32(b, p); p += 4; }
        if (fl & 8) { def.dur = rd32(b, p); p += 4; }
        if (fl & 16) { def.size = rd32(b, p); p += 4; }
        if (fl & 32) def.flags = rd32(b, p);
        const td = child(b, traf, 'tfdt');
        let t = td ? (b[td.from] === 1 ? rd64(b, td.from + 4) : rd32(b, td.from + 4)) : this.next[id] || 0;
        const samples = [];
        let o = base;
        for (const r of boxes(b, traf.from, traf.to)) {
          if (r.type !== 'trun') continue;
          const f = rd32(b, r.from) & 0xffffff, n = rd32(b, r.from + 4);
          let q = r.from + 8, first = null;
          if (f & 1) { o = base + (rd32(b, q) | 0); q += 4; }
          if (f & 4) { first = rd32(b, q); q += 4; }
          for (let i = 0; i < n; i++) {
            const s = { t, d: def.dur, c: 0, s: def.size, k: true, o, e: Math.max(0, def.desc - 1) };
            let flags = i === 0 && first !== null ? first : def.flags;
            if (f & 0x100) { s.d = rd32(b, q); q += 4; }
            if (f & 0x200) { s.s = rd32(b, q); q += 4; }
            if (f & 0x400) { flags = rd32(b, q); q += 4; }
            if (f & 0x800) { s.c = rd32(b, q) | 0; q += 4; }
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
      if (this.abs) { at = Math.min(...this.runs.flatMap((r) => (r.samples.length ? [r.samples[0].o] : []))); this.abs = false; }
      const runs = this.runs.map(({ info, samples }) => ({ info: { ...info, entries: info.entries }, samples: samples.filter((s) => s.o >= at && s.o + s.s <= at + data.length).map((s) => ({ ...s, o: s.o - at })) })).filter((r) => r.samples.length);
      return runs.length ? { data, runs } : null;
    }
  }

  // ── AAC (ADTS) ──
  const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  function aacInfo(b, p) {
    const obj = (b[p + 2] >> 6) + 1, idx = (b[p + 2] >> 2) & 15, ch = ((b[p + 2] & 1) << 2) | (b[p + 3] >> 6);
    const asc = [(obj << 3) | (idx >> 1), ((idx & 1) << 7) | (ch << 3)];
    const esds = box('esds', zeros(4), [3, 25, 0, 1, 0, 4, 17, 0x40, 0x15, 0, 0, 0], u32(0), u32(0), [5, 2, ...asc, 6, 1, 2]);
    return { kind: 'audio', timescale: AAC_RATES[idx], entries: [audioEntry('mp4a', ch || 2, AAC_RATES[idx], esds)], sig: `${obj}/${idx}/${ch}` };
  }
  class AdtsParser {
    constructor() { this.rest = zeros(0); this.next = null; }
    reset() { this.rest = zeros(0); this.next = null; }
    /** pts: saniye (ya da null → kaldığı yerden) */
    push(u8, pts) {
      const b = this.rest.length ? cat([this.rest, u8]) : u8;
      const carried = this.rest.length > 0;
      const parts = [], samples = [];
      let p = 0, o = 0;
      while (p + 7 <= b.length) {
        if (b[p] !== 0xff || (b[p + 1] & 0xf6) !== 0xf0) { p++; continue; }
        const len = ((b[p + 3] & 3) << 11) | (b[p + 4] << 3) | (b[p + 5] >> 5);
        const hdr = b[p + 1] & 1 ? 7 : 9;
        if (len < hdr || ((b[p + 2] >> 2) & 15) > 12) { p++; continue; }
        if (p + len > b.length) break;
        const sig = `${b[p + 2] & 0xfd}/${b[p + 3] >> 6}`;
        if (sig !== this.sig) { this.sig = sig; this.info = aacInfo(b, p); }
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
  class AacDemuxer {
    constructor() { this.a = new AdtsParser(); }
    reset() { this.a.reset(); }
    push(u8) {
      let pts = null, p = 0;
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
    flush() { return []; }
  }

  // ── MPEG-TS (H.264 + AAC) ──
  function parseSps(nal) {
    const b = [];
    for (let i = 1; i < nal.length; i++) { if (i > 2 && nal[i] === 3 && !nal[i - 1] && !nal[i - 2]) continue; b.push(nal[i]); }
    let pos = 24;
    const bit = () => { const v = (b[pos >> 3] >> (7 - (pos & 7))) & 1; pos++; return v; };
    const bits = (n) => { let v = 0; while (n--) v = v * 2 + bit(); return v; };
    const ue = () => { let z = 0; while (!bit() && z < 32) z++; return 2 ** z - 1 + bits(z); };
    const se = () => { const k = ue(); return k & 1 ? (k + 1) / 2 : -k / 2; };
    ue();
    let chroma = 1;
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128].includes(b[0])) {
      chroma = ue();
      if (chroma === 3) bit();
      ue(); ue(); bit();
      if (bit()) for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) if (bit()) { let last = 8, nx = 8; for (let j = 0; j < (i < 6 ? 16 : 64); j++) { if (nx) nx = (last + se() + 256) % 256; last = nx || last; } }
    }
    ue();
    const poc = ue();
    if (poc === 0) ue(); else if (poc === 1) { bit(); se(); se(); for (let n = ue(); n > 0; n--) se(); }
    ue(); bit();
    const w = (ue() + 1) * 16, hm = ue() + 1, frame = bit();
    if (!frame) bit();
    bit();
    let h = hm * 16 * (2 - frame), cw = 0, chh = 0;
    if (bit()) { const l = ue(), r = ue(), t = ue(), bo = ue(); cw = (l + r) * (chroma === 1 || chroma === 2 ? 2 : 1); chh = (t + bo) * (chroma === 1 ? 2 : 1) * (2 - frame); }
    return { w: w - cw, h: h - chh };
  }
  function* nals(b) {
    let start = -1;
    for (let i = 0; i + 2 < b.length; i++) {
      if (b[i + 2] > 1) { i += 2; continue; }
      if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) {
        if (start >= 0) { let e = i; while (e > start && b[e - 1] === 0) e--; yield b.subarray(start, e); }
        start = i + 3;
        i += 2;
      }
    }
    if (start >= 0) { let e = b.length; while (e > start && b[e - 1] === 0) e--; yield b.subarray(start, e); }
  }
  function tsStart(b) {
    // Bazı siteler TS'in önüne sahte resim başlığı ekler; gerçek eşzamanlama noktasını ara.
    for (let i = 0; i < Math.min(b.length - 376, 65536); i++) if (b[i] === 0x47 && b[i + 188] === 0x47 && b[i + 376] === 0x47) return i;
    return b.length === 188 && b[0] === 0x47 ? 0 : -1;
  }
  class TsDemuxer {
    constructor() { this.streams = {}; this.adts = new AdtsParser(); this.rest = zeros(0); this.synced = false; this.unsupported = new Set(); }
    reset() { this.adts.reset(); this.rest = zeros(0); this.ref = undefined; this.synced = false; for (const s of Object.values(this.streams)) s.pes = null; }
    unwrap(t) { if (this.ref === undefined) this.ref = t; while (t - this.ref < -4294967296) t += 8589934592; while (t - this.ref > 4294967296) t -= 8589934592; this.ref = t; return t; }
    push(u8) {
      let b = this.rest.length ? cat([this.rest, u8]) : u8, p = 0;
      if (!this.synced) { p = tsStart(b); if (p < 0) { this.rest = b.slice(-1000); return []; } this.synced = true; }
      this.vid = []; this.aud = [];
      for (; p + 188 <= b.length; p += 188) {
        if (b[p] !== 0x47) { const q = tsStart(b.subarray(p)); if (q < 0) { p = b.length; break; } p += q; }
        const pusi = b[p + 1] & 0x40, pid = ((b[p + 1] & 31) << 8) | b[p + 2], af = (b[p + 3] >> 4) & 3;
        let o = p + 4;
        const end = p + 188;
        if (af & 2) o += 1 + b[o];
        if (!(af & 1) || o >= end) continue;
        if (pid === 0) { if (pusi) o += 1 + b[o]; const n = o + 3 + rd16(b, o + 1) % 4096 - 4; for (o += 8; o + 4 <= n; o += 4) if (rd16(b, o)) { this.pmt = rd16(b, o + 2) & 0x1fff; break; } }
        else if (pid === this.pmt) {
          if (pusi) o += 1 + b[o];
          if (b[o] !== 2) continue;
          const n = Math.min(end, o + 3 + (rd16(b, o + 1) & 0xfff) - 4);
          for (o += 12 + (rd16(b, o + 10) & 0xfff); o + 5 <= n; o += 5 + (rd16(b, o + 3) & 0xfff)) {
            const type = b[o], id = rd16(b, o + 1) & 0x1fff;
            if (this.streams[id]) continue;
            if ([0xdb, 0xcf, 0xc1, 0xc2].includes(type)) throw new DrmError();
            const kind = { 0x1b: 'v', 0x0f: 'a' }[type];
            if (kind && !Object.values(this.streams).some((s) => s.kind === kind)) this.streams[id] = { kind, pes: null };
            else if (!kind && [1, 2, 3, 4, 0x10, 0x11, 0x24, 0x33, 0x81, 0x87].includes(type)) this.unsupported.add(type);
          }
        } else if (this.streams[pid]) {
          const s = this.streams[pid];
          if (pusi) { this.endPes(s); s.pes = []; }
          if (s.pes) s.pes.push(b.subarray(o, end));
        }
      }
      this.rest = b.slice(p);
      return this.drain();
    }
    flush() { this.vid = []; this.aud = []; for (const s of Object.values(this.streams)) this.endPes(s); this.rest = zeros(0); this.synced = false; return this.drain(); }
    endPes(s) {
      if (!s.pes) return;
      const b = cat(s.pes);
      s.pes = null;
      if (b.length < 9 || b[2] !== 1) return;
      const ts = (o) => this.unwrap(((b[o] >> 1) & 7) * 1073741824 + ((b[o + 1] << 22) | ((b[o + 2] >> 1) << 15) | (b[o + 3] << 7) | (b[o + 4] >> 1)));
      const f = b[7] >> 6;
      const pts = f & 2 ? ts(9) : null, dts = f === 3 ? ts(14) : pts;
      const body = b.subarray(9 + b[8]);
      if (s.kind === 'a') { const r = this.adts.push(body, pts === null ? null : pts / 90000); if (r) this.aud.push(r); return; }
      const keep = [], ps = [];
      let key = false, sps = null;
      for (const n of nals(body)) {
        const t = n[0] & 31;
        if (t === 7) { sps = n; ps.push(n); } else if (t === 8) ps.push(n);
        else if (t === 5) { key = true; keep.push(n); } else if (t && t !== 9 && t !== 12) keep.push(n);
      }
      if (sps && ps.length > 1) {
        const pps = ps.filter((n) => (n[0] & 31) === 8);
        const { w, h } = parseSps(sps);
        const avcC = box('avcC', [1, sps[1], sps[2], sps[3], 0xff, 0xe1], u16(sps.length), sps, [pps.length], ...pps.flatMap((n) => [u16(n.length), n]));
        const entry = videoEntry('avc1', w, h, avcC);
        if (!this.vinfo || !same(this.vinfo.entries[0], entry)) this.vinfo = { kind: 'video', timescale: 90000, entries: [entry] };
      }
      if (!keep.length || !this.vinfo) return;
      if (pts === null) { const l = this.vid[this.vid.length - 1]; if (l) for (const n of keep) l.parts.push(u32(n.length), n); return; }
      this.vid.push({ info: this.vinfo, pts, dts, k: key || !!sps, parts: keep.flatMap((n) => [u32(n.length), n]) });
    }
    drain() {
      const out = [...this.aud];
      for (let i = 0; i < this.vid.length;) {
        const info = this.vid[i].info, parts = [], samples = [];
        let o = 0;
        for (; i < this.vid.length && this.vid[i].info === info; i++) {
          const f = this.vid[i], data = cat(f.parts), nx = this.vid[i + 1];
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

  // ── WebM / Matroska (VP8, VP9, AV1, Opus) ──
  class WebmDemuxer {
    constructor() { this.q = new ByteQueue(); this.tracks = {}; this.scale = 1e6; this.cluster = 0; }
    reset() { this.q.clear(); }
    static vint(b, p, keep) {
      if (p >= b.length || !b[p]) return null;
      let n = 1, m = 0x80;
      while (!(b[p] & m)) { m >>= 1; n++; }
      if (p + n > b.length) return null;
      let v = keep ? b[p] : b[p] & (m - 1), ones = (b[p] & (m - 1)) === m - 1;
      for (let i = 1; i < n; i++) { v = v * 256 + b[p + i]; if (b[p + i] !== 255) ones = false; }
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
    static uint(d) { let v = 0; for (const x of d) v = v * 256 + x; return v; }
    push(u8) {
      const q = this.q;
      q.push(u8);
      this.pend = [];
      while (q.size && q.size >= q.need) {
        const b = q.view();
        const id = WebmDemuxer.vint(b, 0, true), sz = id && WebmDemuxer.vint(b, id.n);
        if (!sz) { if (b.length > 12) throw new Error(L('WebM verisi bozuk', 'The WebM data is corrupted')); break; }
        const hdr = id.n + sz.n;
        if (id.v === 0x18538067 || id.v === 0x1f43b675) { q.take(hdr); q.need = 0; continue; } // Segment, Cluster: içine gir
        if (q.size < hdr + sz.v) { q.need = hdr + sz.v; break; }
        q.need = 0;
        this.element(id.v, q.take(hdr + sz.v).subarray(hdr));
      }
      return this.drain();
    }
    flush() { return []; }
    element(id, d) {
      const { els, uint } = WebmDemuxer;
      if (id === 0x1549a966) { for (const e of els(d)) if (e.id === 0x2ad7b1) this.scale = uint(e.d); }
      else if (id === 0x1654ae6b) { this.tracks = {}; const seen = new Set(); for (const e of els(d)) if (e.id === 0xae) this.track(e.d, seen); }
      else if (id === 0xe7) this.cluster = uint(d);
      else if (id === 0xa3) this.block(d, null);
      else if (id === 0xa0) {
        let blk = null, ref = false;
        for (const e of els(d)) { if (e.id === 0xa1) blk = e.d; else if (e.id === 0xfb) ref = true; }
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
        else if (e.id === 0x6d80) { for (const x of els(e.d)) if (x.id === 0x6240) for (const y of els(x.d)) if (y.id === 0x5035) throw new DrmError(); }
        else if (e.id === 0xe0) { for (const x of els(e.d)) { if (x.id === 0xb0) t.w = uint(x.d); else if (x.id === 0xba) t.h = uint(x.d); } }
        else if (e.id === 0xe1) { for (const x of els(e.d)) if (x.id === 0x9f) t.ch = uint(x.d); }
      }
      const kind = { 1: 'video', 2: 'audio' }[t.type];
      if (!kind || seen.has(kind)) return;
      seen.add(kind);
      if (kind === 'video') {
        if (!['V_VP8', 'V_VP9', 'V_AV1'].includes(t.codec)) throw new Error(L(`Desteklenmeyen WebM kodeği: ${t.codec}`, `Unsupported WebM codec: ${t.codec}`));
        t.info = { kind, timescale: 90000, entries: t.codec === 'V_AV1' ? [videoEntry('av01', t.w, t.h, box('av1C', t.priv))] : null };
      } else {
        if (t.codec !== 'A_OPUS') throw new Error(L(`Desteklenmeyen WebM kodeği: ${t.codec}`, `Unsupported WebM codec: ${t.codec}`));
        const p = t.priv, pre = p[10] | (p[11] << 8);
        const dops = box('dOps', [0, p[9]], u16(pre), [p[15], p[14], p[13], p[12], p[17], p[16], p[18]], p.subarray(19));
        t.info = { kind, timescale: 48000, entries: [audioEntry('Opus', p[9], 48000, dops)], mediaTime: pre };
      }
      this.tracks[t.no] = t;
    }
    block(d, key) {
      const no = WebmDemuxer.vint(d, 0), t = this.tracks[no.v];
      if (!t) return;
      const fl = d[no.n + 2];
      if (fl & 6) throw new Error(L('WebM lacing desteklenmiyor', 'WebM lacing is not supported'));
      const sec = ((this.cluster + ((rd16(d, no.n) << 16) >> 16)) * this.scale) / 1e9;
      const data = d.subarray(no.n + 3), k = t.type === 2 || (key === null ? !!(fl & 0x80) : key);
      if (!t.info.entries) {
        let profile = 0, depth = 8, sub = 1;
        if (t.codec === 'V_VP9') {
          profile = ((data[0] >> 5) & 1) | ((data[0] >> 3) & 2);
          if (profile > 1) depth = 10;
          if (profile & 1) sub = 3;
        }
        t.info.entries = [videoEntry(t.codec === 'V_VP9' ? 'vp09' : 'vp08', t.w, t.h, box('vpcC', [1, 0, 0, 0, profile, 51, (depth << 4) | (sub << 1), 1, 1, 1, 0, 0]))];
      }
      this.pend.push({ t, sec, data, k });
    }
    drain() {
      const by = new Map(), parts = [];
      let o = 0;
      for (const p of this.pend) {
        const ts = p.t.info.timescale;
        if (!by.has(p.t)) by.set(p.t, []);
        const a = by.get(p.t), s = { t: Math.round(p.sec * ts), d: 0, c: 0, s: p.data.length, k: p.k, o };
        const l = a[a.length - 1];
        if (l) { l.d = s.t - l.t; p.t.lastD = l.d; }
        a.push(s);
        parts.push(p.data);
        o += p.data.length;
      }
      for (const [t, a] of by) { const l = a[a.length - 1]; l.d = t.lastD || Math.round((t.def || (t.type === 2 ? 0.02 : 1 / 30)) * t.info.timescale); }
      return parts.length ? [{ data: cat(parts), runs: [...by].map(([t, samples]) => ({ info: t.info, samples })) }] : [];
    }
  }

  /** İlk baytlardan kapsayıcı türünü bulur. */
  function sniff(b) {
    if (/^(ftyp|styp|moof|moov|sidx|emsg|free|prft)$/.test(tag4(b, 4))) return 'mp4';
    if (rd32(b, 0) === 0x1a45dfa3 || rd32(b, 0) === 0x1f43b675) return 'webm';
    let p = 0;
    if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) p = 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]);
    if (b[p] === 0xff && (b[p + 1] & 0xe0) === 0xe0 && b[p + 1] !== 0xff) return (b[p + 1] & 0xf6) === 0xf0 ? 'aac' : 'mp3';
    return tsStart(b) >= 0 ? 'ts' : null;
  }
  const makeDemuxer = (type) => ({ mp4: () => new Mp4Demuxer(), webm: () => new WebmDemuxer(), ts: () => new TsDemuxer(), aac: () => new AacDemuxer() }[type] || (() => null))();

  // ───────────────────────────── Liste ayrıştırma ─────────────────────────────
  function parseM3U8(text, base) {
    const attrs = (s) => { const o = {}; for (const m of s.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) o[m[1]] = m[2].replace(/^"|"$/g, ''); return o; };
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const variants = [], audios = [], segs = [];
    let inf = null, dur = 0, disc = 0, key = null, map = null, range = null, seq = 0, time = 0, live = true, target = 6, drm = false, gap = false, lastEnd = {};
    const parseRange = (s, url) => { const [n, o] = s.split('@').map(Number); const from = Number.isFinite(o) ? o : lastEnd[url] || 0; lastEnd[url] = from + n; return [from, from + n - 1]; };
    for (const l of lines) {
      const i = l.indexOf(':'), tag = l[0] === '#' ? (i < 0 ? l : l.slice(0, i)) : null, v = i < 0 ? '' : l.slice(i + 1);
      if (tag === '#EXT-X-STREAM-INF') inf = attrs(v);
      else if (tag === '#EXT-X-MEDIA') { const a = attrs(v); if (a.TYPE === 'AUDIO') audios.push({ group: a['GROUP-ID'], name: a.NAME || a.LANGUAGE || L('Ses', 'Audio'), lang: a.LANGUAGE || '', url: a.URI ? absUrl(a.URI, base) : null, def: a.DEFAULT === 'YES' }); }
      else if (tag === '#EXTINF') dur = parseFloat(v) || 0;
      else if (tag === '#EXT-X-DISCONTINUITY') disc++;
      else if (tag === '#EXT-X-MEDIA-SEQUENCE') seq = parseInt(v, 10) || 0;
      else if (tag === '#EXT-X-TARGETDURATION') target = parseFloat(v) || 6;
      else if (tag === '#EXT-X-ENDLIST') live = false;
      else if (tag === '#EXT-X-PLAYLIST-TYPE' && v === 'VOD') live = false;
      else if (tag === '#EXT-X-GAP') gap = true;
      else if (tag === '#EXT-X-BYTERANGE') range = v;
      else if (tag === '#EXT-X-MAP') { const a = attrs(v), url = absUrl(a.URI, base); map = { url, range: a.BYTERANGE ? parseRange(a.BYTERANGE, url) : null, key }; }
      else if (tag === '#EXT-X-KEY' || tag === '#EXT-X-SESSION-KEY') {
        const a = attrs(v);
        if (a.METHOD === 'NONE') key = null;
        else if (a.METHOD === 'AES-128' && (!a.KEYFORMAT || a.KEYFORMAT === 'identity')) key = { url: absUrl(a.URI, base), iv: a.IV || null };
        else drm = true;
      } else if (!tag) {
        const url = absUrl(l, base);
        if (inf) {
          const [w, h] = (inf.RESOLUTION || '').split('x').map(Number);
          variants.push({ url, bw: +inf.BANDWIDTH || 0, avg: +inf['AVERAGE-BANDWIDTH'] || 0, w, h: h || 0, fps: +inf['FRAME-RATE'] || 0, codecs: inf.CODECS || '', audio: inf.AUDIO });
          inf = null;
        } else {
          if (!gap && url) segs.push({ url, range: range ? parseRange(range, url) : null, dur, time, grp: disc, key, map, seq });
          seq++; time += dur; range = null; gap = false;
        }
      }
    }
    if (variants.length) return { master: true, variants: variants.sort((a, b) => b.h - a.h || b.bw - a.bw), audios, drm };
    return { master: false, segs, live, target, drm, duration: time };
  }

  function parseXml(text) {
    let src = text;
    // Trusted Types zorunlu sayfalarda DOMParser yalnızca politika üzerinden çalışır.
    try { if (W.trustedTypes) src = W.trustedTypes.createPolicy(`vy-${Math.random().toString(36).slice(2)}`, { createHTML: (s) => s }).createHTML(text); } catch { /* politika izinli değil, düz metni dene */ }
    return new DOMParser().parseFromString(src, 'application/xml');
  }
  function parseMPD(text, base) {
    const doc = parseXml(text), root = doc.documentElement;
    if (!root || root.localName !== 'MPD') throw new Error(L('MPD okunamadı', 'Couldn’t read the MPD'));
    const kids = (el, n) => [...el.children].filter((c) => c.localName === n);
    const iso = (s) => { const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(s || ''); return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : null; };
    const baseOf = (el, b) => { const k = kids(el, 'BaseURL')[0]; return k ? absUrl(k.textContent.trim(), b) : b; };
    const total = iso(root.getAttribute('mediaPresentationDuration'));
    const live = root.getAttribute('type') === 'dynamic';
    const rootBase = baseOf(root, base);
    let clock = 0, drm = false;
    const pels = kids(root, 'Period');
    const periods = pels.map((P, pi) => {
      const start = iso(P.getAttribute('start')) ?? clock;
      const nextStart = pels[pi + 1] && iso(pels[pi + 1].getAttribute('start'));
      const dur = iso(P.getAttribute('duration')) ?? (nextStart != null ? nextStart - start : total != null ? total - start : 0);
      clock = start + dur;
      const pBase = baseOf(P, rootBase), reps = [];
      for (const A of kids(P, 'AdaptationSet')) {
        const aBase = baseOf(A, pBase);
        if (kids(A, 'ContentProtection').length) drm = true;
        for (const R of kids(A, 'Representation')) {
          if (kids(R, 'ContentProtection').length) drm = true;
          const at = (n) => R.getAttribute(n) || A.getAttribute(n) || '';
          const mime = at('mimeType') || `${A.getAttribute('contentType') || ''}/`;
          const kind = mime.split('/')[0];
          if (kind !== 'video' && kind !== 'audio') continue;
          const rBase = baseOf(R, aBase);
          const chain = [R, A, P];
          const find = (n) => chain.map((e) => kids(e, n)[0]).filter(Boolean);
          const get = (els, n) => { for (const e of els) if (e.hasAttribute(n)) return e.getAttribute(n); return null; };
          const rep = { id: at('id'), kind, mime, bw: +at('bandwidth') || 0, w: +at('width') || 0, h: +at('height') || 0, codecs: at('codecs'), lang: at('lang'), segs: [] };
          const tmpl = find('SegmentTemplate'), list = find('SegmentList'), sb = find('SegmentBase');
          const conf = tmpl.length ? tmpl : list.length ? list : sb;
          const ts = +get(conf, 'timescale') || 1, pto = +get(conf, 'presentationTimeOffset') || 0;
          const off = start - pto / ts;
          const timeline = () => {
            const T = conf.map((e) => kids(e, 'SegmentTimeline')[0]).find(Boolean);
            const res = [];
            if (T) {
              const S = kids(T, 'S');
              let t = 0;
              S.forEach((s, i) => {
                if (s.hasAttribute('t')) t = +s.getAttribute('t');
                const d = +s.getAttribute('d');
                let r = +s.getAttribute('r') || 0;
                if (r < 0) { const end = S[i + 1] ? +S[i + 1].getAttribute('t') : pto + dur * ts; r = Math.ceil((end - t) / d) - 1; }
                for (let k = 0; k <= r; k++) { res.push({ t, d }); t += d; }
              });
            } else {
              const d = +get(conf, 'duration');
              if (d) {
                const s0 = +(get(conf, 'startNumber') ?? 1), e0 = get(conf, 'endNumber');
                const n = e0 ? +e0 - s0 + 1 : Math.ceil((dur * ts) / d - 1e-6);
                for (let k = 0; k < n; k++) res.push({ t: pto + k * d, d });
              }
            }
            return res;
          };
          if (tmpl.length) {
            const fill = (s, n, t) => s.replace(/\$(\w*)(?:%0(\d+)d)?\$/g, (_, k, w) => { if (!k) return '$'; const v = { Number: n, Time: t, Bandwidth: rep.bw, RepresentationID: rep.id }[k]; return w ? String(v).padStart(+w, '0') : v; });
            const init = get(tmpl, 'initialization'), media = get(tmpl, 'media'), s0 = +(get(tmpl, 'startNumber') ?? 1);
            const map = init ? { url: absUrl(fill(init, 0, 0), rBase), range: null } : null;
            if (media) timeline().forEach((x, i) => rep.segs.push({ url: absUrl(fill(media, s0 + i, x.t), rBase), range: null, dur: x.d / ts, time: start + (x.t - pto) / ts, off, map }));
          } else if (list.length) {
            const I = list.map((e) => kids(e, 'Initialization')[0]).find(Boolean);
            const rng = (s) => (s ? s.split('-').map(Number) : null);
            const map = I ? { url: absUrl(I.getAttribute('sourceURL') || '', rBase), range: rng(I.getAttribute('range')) } : null;
            const tl = timeline();
            kids(list[0], 'SegmentURL').forEach((u, i) => { const x = tl[i] || { t: i * (+get(conf, 'duration') || 1), d: +get(conf, 'duration') || 1 }; rep.segs.push({ url: absUrl(u.getAttribute('media') || '', rBase), range: rng(u.getAttribute('mediaRange')), dur: x.d / ts, time: start + (x.t - pto) / ts, off, map }); });
          } else rep.segs.push({ url: rBase, whole: true, dur, time: start, off, map: null });
          if (rep.segs.length) reps.push(rep);
        }
      }
      return reps;
    }).filter((r) => r.length);
    if (!periods.length) throw new Error(L('MPD içinde oynatılabilir akış yok', 'The MPD has no playable stream'));
    // Sonraki dönemlerde, seçilen kaliteye en yakın akışı bul ve uç uca ekle.
    const join = (rep) => ({ ...rep, segs: periods.flatMap((p, i) => { if (!i) return rep.segs; const c = p.filter((r) => r.kind === rep.kind); const score = (r) => (r.lang === rep.lang ? 0 : 1e12) + Math.abs(r.h - rep.h) * 1e8 + Math.abs(r.bw - rep.bw); return c.length ? c.sort((a, b) => score(a) - score(b))[0].segs : []; }) });
    const pick = (k) => periods[0].filter((r) => r.kind === k).sort((a, b) => b.h - a.h || b.bw - a.bw).map(join);
    return { videos: pick('video'), audios: pick('audio'), live, drm, duration: total ?? clock };
  }

  // ───────────────────────────── Ağ ─────────────────────────────
  const route = {}; // origin → son başarılı yöntem
  const parseHeaders = (s) => { const o = {}; for (const l of (s || '').split(/\r?\n/)) { const i = l.indexOf(':'); if (i > 0) o[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); } return o; };

  async function viaPage(url, o, credentials) {
    let r;
    try { r = await nativeFetch(url, { credentials, signal: o.signal, headers: o.range ? { Range: `bytes=${o.range[0]}-${o.range[1]}` } : {} }); } catch (e) { if (o.signal?.aborted) throw new AbortedError(); throw new HttpError(0); }
    if (!r.ok) { r.body?.cancel().catch(() => {}); throw new HttpError(r.status); }
    const headers = Object.fromEntries(r.headers);
    if (o.headOnly) { r.body?.cancel().catch(() => {}); return { status: r.status, headers }; }
    if (!r.body) return { status: r.status, headers, data: new Uint8Array(await r.arrayBuffer()) };
    const rd = r.body.getReader(), parts = [];
    try {
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        o.onBytes?.(value.length);
        if (o.onChunk) await o.onChunk(value); else parts.push(value);
      }
    } catch (e) { if (o.signal?.aborted) throw new AbortedError(); if (o.onChunk) throw e; throw new HttpError(0); }
    return { status: r.status, headers, data: parts.length === 1 ? parts[0] : cat(parts) };
  }
  function viaGM(url, o) {
    return new Promise((res, rej) => {
      const headers = { Referer: o.referer || location.href };
      if (o.range) headers.Range = `bytes=${o.range[0]}-${o.range[1]}`;
      let seen = 0, done = false, req = null;
      const finish = (fn, v) => { if (done) return; done = true; o.signal?.removeEventListener('abort', stop); fn(v); };
      const stop = () => { finish(rej, new AbortedError()); req?.abort?.(); };
      const early = (r) => {
        if (!o.headOnly || done || !(r.readyState >= 2) || !r.status) return;
        if (r.status >= 400) finish(rej, new HttpError(r.status)); else finish(res, { status: r.status, headers: parseHeaders(r.responseHeaders) });
        setTimeout(() => req?.abort?.(), 0);
      };
      if (o.signal?.aborted) return stop();
      o.signal?.addEventListener('abort', stop);
      let host = '';
      try { host = new URL(o.referer || location.href).hostname; } catch { /* boş kalsın */ }
      req = GM_xmlhttpRequest({
        method: 'GET', url, headers, responseType: 'arraybuffer', timeout: o.long ? 0 : 60000,
        // Kötü niyetli bir sayfa, listeye başka sitelerin adresini koyup oturumlu veriyi çektiremesin.
        anonymous: siteOf(new URL(url).hostname) !== siteOf(host),
        onreadystatechange: early,
        onprogress: (e) => { early(e); if (!done && e.loaded > seen) { o.onBytes?.(e.loaded - seen); seen = e.loaded; } },
        onload: (r) => {
          if (r.status >= 400 || !r.status) return finish(rej, new HttpError(r.status));
          const data = r.response ? new Uint8Array(r.response) : zeros(0);
          if (data.length > seen) o.onBytes?.(data.length - seen);
          finish(res, { status: r.status, headers: parseHeaders(r.responseHeaders), data });
        },
        onerror: () => finish(rej, new HttpError(0)), ontimeout: () => finish(rej, new HttpError(0)), onabort: () => finish(rej, new AbortedError()),
      });
    });
  }
  const METHODS = { page: (u, o) => viaPage(u, o, 'same-origin'), cred: (u, o) => viaPage(u, o, 'include'), gm: viaGM };
  async function request(url, o = {}) {
    if (!isHttp(url)) throw new Error(L('Geçersiz adres', 'Invalid address'));
    const org = originOf(url);
    let order = org === location.origin ? ['page', 'gm'] : ['page', 'cred', 'gm'];
    if (location.protocol === 'https:' && url.startsWith('http:')) order = ['gm'];
    if (o.prefer) order = [o.prefer, ...order.filter((m) => m !== o.prefer)];
    else if (route[org]) order = [route[org], ...order.filter((m) => m !== route[org])];
    let err;
    for (const m of order) {
      try {
        const r = await METHODS[m](url, o);
        if (!o.prefer) route[org] = m;
        return r;
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        err = !err || e.status ? e : err;
        if ([404, 410, 416, 429].includes(e.status) || e.status >= 500) break;
      }
    }
    throw err;
  }
  const getText = async (url, o) => new TextDecoder().decode((await request(url, o)).data);

  async function probe(url, referer, signal) {
    let best = null;
    for (const prefer of originOf(url) === location.origin ? ['page', 'gm'] : ['gm', 'page']) {
      try {
        const r = await request(url, { prefer, range: [0, 0], headOnly: true, referer, signal });
        const total = +(/\/(\d+)$/.exec(r.headers['content-range'] || '') || [])[1] || 0;
        const res = { ranged: r.status === 206 && total > 0, size: total || (r.status === 200 ? +r.headers['content-length'] || 0 : 0), type: (r.headers['content-type'] || '').split(';')[0] };
        if (res.ranged) return res;
        best = best && best.size ? best : res;
      } catch (e) { if (e instanceof AbortedError) throw e; }
    }
    return best || { ranged: false, size: 0, type: '' };
  }

  // ───────────────────────────── Görevler ─────────────────────────────
  const tasks = [];
  class Task {
    constructor(title) {
      Object.assign(this, { title, status: 'run', done: 0, total: 0, bytes: 0, note: '', warn: '', log: [], started: Date.now(), ac: new AbortController(), stopped: false, waiters: [] });
      this.stopP = new Promise((r) => { this.stopR = r; });
      tasks.unshift(this);
      ui.changed();
    }
    get signal() { return this.ac.signal; }
    get active() { return this.status === 'run' || this.status === 'pause'; }
    pause(note = '') { if (this.status === 'run') { this.status = 'pause'; this.note = note; } ui.changed(); }
    resume() { if (this.status === 'pause') { this.status = 'run'; this.note = ''; } this.waiters.splice(0).forEach((f) => f()); ui.changed(); }
    cancel() { this.status = 'cancel'; this.ac.abort(); this.stopR(); this.resume(); }
    /** Erken bitir: o ana kadar ineni dosyaya yaz. */
    finishEarly() { this.stopped = true; this.stopR(); this.resume(); }
    async gate() { while (this.status === 'pause') await new Promise((r) => this.waiters.push(r)); if (this.signal.aborted) throw new AbortedError(); }
    addBytes(n) { this.bytes += n; const t = Date.now(); this.log.push([t, n]); while (this.log.length && t - this.log[0][0] > 4000) this.log.shift(); }
    get speed() { const t = Date.now(); const a = this.log.filter((x) => t - x[0] < 4000); return a.length ? a.reduce((s, x) => s + x[1], 0) / Math.max(1, Math.min(4, (t - this.started) / 1000)) : 0; }
    /** Yeniden denemeli istek; ısrarla başarısızsa görevi duraklatır, "Devam" ile kaldığı yerden sürer. */
    async get(url, o = {}) {
      for (let i = 0; ; i++) {
        await this.gate();
        let got = 0;
        try {
          const r = await request(url, { ...o, signal: this.signal, onBytes: (n) => { got += n; this.addBytes(n); } });
          if (o.range && r.status === 206 && o.exact && r.data.length !== o.range[1] - o.range[0] + 1) throw new HttpError(0);
          if (o.range && r.status === 200) { if (r.data.length < o.range[1]) throw new HttpError(0); r.data = r.data.subarray(o.range[0], o.range[1] + 1); }
          return r.data;
        } catch (e) {
          this.bytes -= got;
          if (!(e instanceof HttpError)) throw e;
          if (e.status === 403 || e.status === 401) delete route[originOf(url)];
          if (o.optional && (e.status === 404 || e.status === 410)) return null;
          if (i < 4) { await sleep(400 * 2 ** i); continue; }
          this.pause(L(`${e.message}. “Devam” ile yeniden dene.`, `${e.message}. Choose “Resume” to try again.`));
          i = -1;
        }
      }
    }
  }

  /** İşleri n paralel yürütür, sonuçları sırayla tüketir. */
  async function pool(task, gen, work, consume) {
    const q = [];
    let active = 0, ended = false, genErr = null, waiters = [];
    const notify = () => { const w = waiters; waiters = []; w.forEach((f) => f()); };
    const changed = () => Promise.race([new Promise((r) => waiters.push(r)), task.stopP]);
    const n = Math.max(1, settings.threads);
    (async () => {
      for await (const job of gen) {
        while ((active >= n || q.length >= n * 3) && !task.stopped && !task.signal.aborted) await changed();
        if (task.stopped || task.signal.aborted) break;
        active++;
        const slot = { job };
        slot.p = work(job).then((v) => { slot.v = v; }, (e) => { slot.e = e; }).finally(() => { slot.ok = true; active--; notify(); });
        q.push(slot);
        notify();
      }
    })().catch((e) => { genErr = e; }).finally(() => { ended = true; notify(); });
    for (;;) {
      if (task.signal.aborted) throw new AbortedError();
      if (q.length) {
        const s = q[0];
        if (!s.ok) await Promise.race([s.p, task.stopP]);
        if (task.signal.aborted) throw new AbortedError();
        if (!s.ok) return;
        if (s.e) throw s.e;
        await consume(s.job, s.v);
        q.shift();
        notify();
      } else if (genErr) throw genErr;
      else if (ended || task.stopped) return;
      else await changed();
    }
  }

  // ── Segment indirme (HLS + DASH) ──
  const keyCache = new Map();
  async function decrypt(task, data, key, seq, referer) {
    if (!W.crypto.subtle) throw new Error(L('Şifreli akış yalnızca HTTPS sayfalarda çözülebilir', 'Encrypted streams can only be decoded on HTTPS pages'));
    if (!keyCache.has(key.url)) keyCache.set(key.url, task.get(key.url, { referer }).then((raw) => W.crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['decrypt'])));
    let k;
    try { k = await keyCache.get(key.url); } catch (e) { keyCache.delete(key.url); throw e; }
    const iv = key.iv ? new Uint8Array(key.iv.replace(/^0x/i, '').padStart(32, '0').match(/../g).map((x) => parseInt(x, 16))) : new Uint8Array([...zeros(8), ...u64(seq)]);
    return new Uint8Array(await W.crypto.subtle.decrypt({ name: 'AES-CBC', iv }, k, data));
  }

  /** Tek dosyalık DASH akışını aralıklara böler. */
  async function expandWhole(task, segs, referer) {
    const out = [];
    for (const s of segs) {
      if (!s.whole) { out.push(s); continue; }
      const { ranged, size } = await probe(s.url, referer, task.signal);
      if (!ranged) { out.push(s); continue; }
      const step = 4 << 20, n = Math.ceil(size / step);
      for (let i = 0; i < n; i++) out.push({ ...s, range: [i * step, Math.min(size, (i + 1) * step) - 1], time: s.time + (s.dur * i) / n, cont: i > 0, partial: true });
    }
    return out;
  }

  function keepKinds(batch, accept) {
    const runs = batch.runs.filter((r) => accept.has(r.info.kind));
    if (runs.length === batch.runs.length) return batch;
    const parts = [];
    let o = 0;
    for (const r of runs) r.samples = r.samples.map((s) => { parts.push(batch.data.subarray(s.o, s.o + s.s)); const x = { ...s, o }; o += s.s; return x; });
    return { data: cat(parts), runs };
  }

  /**
   * sources: [{ key, segs, accept:Set, live, reload }]
   * Akışları zaman sırasıyla iç içe indirir ve tek MP4'e yazar.
   * Tanınmayan kodeklerde dönüştürmeden, ham hâliyle birleştirir.
   */
  async function downloadStreams(task, sources, sink, name, referer) {
    for (const s of sources) s.segs = await expandWhole(task, s.segs, referer);
    if (sources.some((s) => !s.segs.length)) throw new Error(L('Listede indirilecek parça yok', 'The playlist has no segments to download'));
    const maps = new Map();
    const getMap = (seg) => {
      const id = `${seg.map.url}|${seg.map.range}`;
      if (!maps.has(id)) maps.set(id, task.get(seg.map.url, { range: seg.map.range, referer }).then((d) => (seg.map.key ? decrypt(task, d, seg.map.key, seg.seq, referer) : d)));
      return maps.get(id).then((data) => ({ id, data }));
    };
    const load = ({ src, seg }) => (seg.p ||= (async () => {
      const [map, raw] = await Promise.all([seg.map ? getMap(seg) : null, task.get(seg.url, { range: seg.range, referer, optional: src.live })]);
      if (!raw) return null;
      return { map, data: seg.key ? await decrypt(task, raw, seg.key, seg.seq, referer) : raw };
    })());

    // Ön denetim: her akışın ilk parçasıyla biçimi belirle.
    let raw = false;
    for (const src of sources) {
      const f = await load({ src, seg: src.segs[0] });
      if (!f) throw new Error(L('İlk parça alınamadı', 'Couldn’t get the first segment'));
      src.type = sniff(f.map ? f.map.data : f.data);
      const dem = makeDemuxer(src.type);
      if (!dem) { raw = true; continue; }
      try {
        const got = [...(f.map ? dem.push(f.map.data) : []), ...dem.push(f.data), ...dem.flush()];
        if (dem.unsupported?.size || (src.type === 'ts' && !got.length)) raw = true;
      } catch (e) { if (e instanceof DrmError) throw e; raw = true; }
    }
    task.total = sources.reduce((n, s) => n + s.segs.length, 0);
    const anyLive = sources.some((s) => s.live);
    if (anyLive) task.live = true;

    const merged = () => sources.flatMap((src) => src.segs.map((seg) => ({ src, seg }))).sort((a, b) => a.seg.time - b.seg.time);
    async function* jobs() {
      yield* merged();
      for (const s of sources) s.lastSeg = s.segs[s.segs.length - 1];
      while (sources.some((s) => s.live) && !task.stopped && !task.signal.aborted) {
        await Promise.race([sleep(Math.max(1000, sources[0].target * 500)), task.stopP]);
        for (const s of sources) {
          s.segs = [];
          if (!s.live || task.stopped) continue;
          let pl;
          try { pl = parseM3U8(await getText(s.url, { referer, signal: task.signal }), s.url); } catch (e) { if (e instanceof AbortedError) throw e; continue; }
          let prev = null;
          for (const seg of pl.segs) {
            const l = s.lastSeg, jump = prev ? seg.grp - prev.grp : 0;
            prev = { grp: seg.grp };
            if (seg.seq <= l.seq) continue;
            seg.grp = l.grp + jump;
            seg.time = l.time + l.dur;
            s.segs.push((s.lastSeg = seg));
          }
          if (!pl.live) s.live = false;
        }
        yield* merged();
      }
    }

    if (raw) {
      const ext = { ts: 'ts', mp4: 'mp4', webm: 'webm', aac: 'aac', mp3: 'mp3' };
      const base = name.replace(/\.[^.]+$/, '');
      sources.forEach((s, i) => { s.sink = i ? new BlobSink() : sink; s.name = `${base}${i ? L('.ses', '.audio') : ''}.${ext[s.type] || 'ts'}`; });
      task.warn = sources.length > 1 ? L('Kodek birleştirmeye uygun değil; ses ve görüntü ayrı dosyalara kaydedildi.', 'This codec can’t be merged, so audio and video were saved as separate files.') : L('Kodek MP4’e çevrilemedi; özgün biçimiyle kaydedildi (VLC ile açılır).', 'This codec can’t be converted to MP4, so the original format was saved (opens in VLC).');
      await pool(task, jobs(), load, async ({ src, seg }, v) => {
        seg.p = null;
        task.done++;
        if (!v) return;
        if (v.map && v.map.id !== src.mapId) { src.mapId = v.map.id; await src.sink.write(v.map.data); }
        const skip = src.type === 'ts' ? Math.max(0, tsStart(v.data)) : 0;
        await src.sink.write(v.data.subarray(skip));
      });
      for (const s of sources) await s.sink.close(s.name, mimeOf(s.name.split('.').pop()));
      return;
    }

    const w = new Mp4Writer(sink);
    await w.begin();
    let missing = 0;
    await pool(task, jobs(), load, async ({ src, seg }, v) => {
      seg.p = null;
      task.done++;
      if (!v) { missing++; return; }
      const newGroup = seg.grp !== undefined && seg.grp !== src.grp;
      if (!src.dem || newGroup) {
        const old = src.dem;
        src.dem = makeDemuxer(v.map ? sniff(v.map.data) : sniff(v.data) || src.type);
        if (!src.dem) throw new Error(L('Akış biçimi yarıda değişti', 'The stream format changed partway through'));
        if (old instanceof Mp4Demuxer && src.dem instanceof Mp4Demuxer && v.map && v.map.id === src.mapId) src.dem.tracks = old.tracks;
        if (!(v.map && v.map.id === src.mapId && src.dem instanceof Mp4Demuxer)) src.mapId = null;
      }
      if (v.map && v.map.id !== src.mapId) { src.mapId = v.map.id; src.dem.push(v.map.data); }
      const got = [...src.dem.push(v.data), ...(seg.partial ? [] : src.dem.flush())];
      if (newGroup && got.length) {
        // Reklam/bölüm geçişinde zaman damgaları sıfırlanır; oynatma listesinin saatine hizala.
        const first = Math.min(...got.flatMap((b) => b.runs.map((r) => (r.samples[0].t + r.samples[0].c) / r.info.timescale)));
        if (src.origin === undefined) { src.origin = first - seg.time; src.shift = 0; } else src.shift = seg.time + src.origin - first;
        src.grp = seg.grp;
      }
      for (const b of got) await w.addBatch(src.key, keepKinds(b, src.accept), seg.off ?? src.shift ?? 0);
    });
    for (const src of sources) if (src.dem) for (const b of src.dem.flush()) await w.addBatch(src.key, keepKinds(b, src.accept), src.shift || 0);
    if (missing) task.warn = L(`${missing} parça sunucuda bulunamadı; kayıtta kısa atlamalar olabilir.`, `${missing} ${missing === 1 ? 'segment was' : 'segments were'} missing on the server, so the file may have short gaps.`);
    task.note = L('Dosya hazırlanıyor…', 'Preparing the file…');
    const { duration } = await w.finish();
    task.note = fmtTime(duration);
    await sink.close(name, mimeOf(name.split('.').pop()));
  }

  // ── Doğrudan dosya ──
  async function downloadDirect(task, url, sink, name, referer) {
    const { ranged, size } = await probe(url, referer, task.signal);
    task.size = size;
    if (ranged) {
      const step = Math.min(8 << 20, Math.max(1 << 20, Math.ceil(size / (settings.threads * 8))));
      task.total = Math.ceil(size / step);
      const gen = (function* () { for (let i = 0; i < task.total; i++) yield [i * step, Math.min(size, (i + 1) * step) - 1]; })();
      await pool(task, gen, (range) => task.get(url, { range, referer, exact: true }), async (_, data) => { await sink.write(data); task.done++; });
    } else if (size > 1.5 * 2 ** 30 && sink instanceof BlobSink) {
      task.note = L('Tarayıcının indirme yöneticisine devredildi', 'Handed over to the browser’s download manager');
      await new Promise((res, rej) => GM_download({ url, name, headers: { Referer: referer }, onload: res, onerror: (e) => rej(new Error(L(`Tarayıcı indiremedi: ${e?.error || 'bilinmeyen hata'}`, `The browser couldn’t download it: ${e?.error || 'unknown error'}`))) }));
      return;
    } else {
      const r = await request(url, { referer, long: true, signal: task.signal, onBytes: (n) => task.addBytes(n), onChunk: (c) => sink.write(c) });
      if (r.data?.length) await sink.write(r.data);
    }
    await sink.close(name, mimeOf(name.split('.').pop()));
  }

  // ───────────────────────────── MSE yakalama ─────────────────────────────
  // MSE: oynatıcının tarayıcıya verdiği ses/görüntü baytlarını kopyalar.
  const mseList = [];
  let mseSeq = 0;
  class Capture {
    constructor(ms) { Object.assign(this, { ms: new WeakRef(ms), buffers: [], bytes: 0, urls: new Set(), full: false, drm: false, at: Date.now(), type: 'mse', key: `mse:${++mseSeq}` }); }
    get mimes() { return this.buffers.map((b) => b.mime); }
    video() { for (const v of media()) if (this.urls.has(v.currentSrc) || this.urls.has(v.src) || (v.srcObject && v.srcObject === this.ms.deref())) return v; return null; }
    /** Tüm izlerde yakalanmış ortak aralıklar */
    covered() {
      const act = this.buffers.filter((b) => b.log.length);
      if (!act.length) return [];
      return act.map((b) => b.ranges).reduce((A, B) => { const r = []; for (const [a, b] of A) for (const [c, d] of B) if (Math.min(b, d) > Math.max(a, c)) r.push([Math.max(a, c), Math.min(b, d)]); return r; });
    }
    seconds() { return this.covered().reduce((s, [a, b]) => s + b - a, 0); }
  }
  const addRange = (rs, a, b) => { const out = []; for (const r of rs) { if (r[1] < a - 0.15 || r[0] > b + 0.15) out.push(r); else { a = Math.min(a, r[0]); b = Math.max(b, r[1]); } } out.push([a, b]); return out.sort((x, y) => x[0] - y[0]); };
  function trimCaptures(cur) {
    const limit = settings.mseLimitMB * 2 ** 20;
    let sum = mseList.reduce((s, c) => s + c.bytes, 0);
    for (const c of [...mseList]) {
      if (sum <= limit) return;
      if (c === cur || c.busy) continue;
      sum -= c.bytes;
      mseList.splice(mseList.indexOf(c), 1);
      c.buffers.forEach((b) => { b.log = []; });
      c.dead = true;
    }
    if (sum > limit) cur.full = true;
  }

  const wrap = (obj, name, apply) => { const f = obj?.[name]; if (typeof f === 'function') { try { obj[name] = new Proxy(f, { apply }); } catch { /* salt okunur */ } } };
  const blobUrls = new Map();

  function hookMse() {
    const sbMap = new WeakMap(), msMap = new WeakMap();
    const capOf = (ms) => { let c = msMap.get(ms); if (!c) { msMap.set(ms, (c = new Capture(ms))); mseList.push(c); } return c; };
    for (const MS of new Set([W.MediaSource, W.ManagedMediaSource].filter(Boolean))) {
      wrap(MS.prototype, 'addSourceBuffer', (f, self, args) => {
        const sb = Reflect.apply(f, self, args);
        try {
          const cap = capOf(self), rec = { cap, mime: String(args[0]), log: [], ranges: [] };
          cap.buffers.push(rec);
          sbMap.set(sb, rec);
          sb.addEventListener('updateend', () => { try { for (let i = 0; i < sb.buffered.length; i++) rec.ranges = addRange(rec.ranges, sb.buffered.start(i), sb.buffered.end(i)); } catch { /* kaldırılmış tampon */ } });
          ui.changed();
        } catch { /* sayfanın akışını bozma */ }
        return sb;
      });
    }
    const SB = W.SourceBuffer?.prototype;
    wrap(SB, 'appendBuffer', (f, self, args) => {
      const out = Reflect.apply(f, self, args);
      try {
        const rec = sbMap.get(self);
        if (rec && !rec.cap.full && !rec.cap.dead && !rec.cap.drm) {
          const blob = new Blob([args[0]]);
          const first = !rec.cap.bytes;
          rec.log.push({ n: ++mseSeq, blob, off: self.mode === 'sequence' ? 0 : self.timestampOffset, mime: rec.mime });
          rec.cap.bytes += blob.size;
          trimCaptures(rec.cap);
          if (first) ui.changed();
        }
      } catch { /* sayfanın akışını bozma */ }
      return out;
    });
    wrap(SB, 'abort', (f, self, args) => { sbMap.get(self)?.log.push({ n: ++mseSeq, abort: true }); return Reflect.apply(f, self, args); });
    wrap(SB, 'changeType', (f, self, args) => { const o = Reflect.apply(f, self, args); const r = sbMap.get(self); if (r) r.mime = String(args[0]); return o; });
    wrap(W.URL, 'createObjectURL', (f, self, args) => {
      const url = Reflect.apply(f, self, args);
      try {
        const o = args[0];
        if (o && (o instanceof (W.MediaSource || Blob) || (W.ManagedMediaSource && o instanceof W.ManagedMediaSource))) capOf(o).urls.add(url);
        else if (o instanceof W.Blob && /^(video|audio)\//.test(o.type)) blobUrls.set(url, o);
      } catch { /* yoksay */ }
      return url;
    });
  }

  async function downloadCapture(task, cap, sink, name) {
    cap.busy = true;
    try {
      const recs = cap.buffers.filter((b) => b.log.length);
      if (!recs.length) throw new Error(L('Henüz yakalanmış veri yok', 'Nothing has been captured yet'));
      const all = recs.flatMap((r, i) => r.log.map((e) => ({ r, e, i }))).sort((a, b) => a.e.n - b.e.n);
      const w = new Mp4Writer(sink);
      await w.begin();
      task.total = all.length;
      const state = new Map();
      for (const { r, e, i } of all) {
        await task.gate();
        let s = state.get(r);
        task.done++;
        if (e.abort) { s?.dem.reset(); continue; }
        const data = new Uint8Array(await e.blob.arrayBuffer());
        if (!s || s.mime !== e.mime) {
          const type = /webm/.test(e.mime) ? 'webm' : /mp4/.test(e.mime) ? 'mp4' : /mp2t/.test(e.mime) ? 'ts' : /aac/.test(e.mime) ? 'aac' : sniff(data);
          const dem = makeDemuxer(type);
          if (!dem) throw new Error(L(`Desteklenmeyen akış türü: ${e.mime}`, `Unsupported stream type: ${e.mime}`));
          state.set(r, (s = { dem, mime: e.mime }));
        }
        for (const b of s.dem.push(data)) await w.addBatch(i, b, e.off || 0);
      }
      const { tracks, duration } = await w.finish();
      if (tracks.some((t) => t.entries.length > 1)) task.warn = L('Yakalama sırasında kalite değişmiş; bazı oynatıcılarda sorun olursa kaliteyi sabitleyip yeniden dene.', 'The quality changed during capture. If the file doesn’t play well, lock the quality in the player and try again.');
      task.note = fmtTime(duration);
      await sink.close(name, mimeOf(name.split('.').pop()));
    } catch (e) { if (e instanceof DrmError) cap.drm = true; throw e; } finally { cap.busy = false; }
  }

  /** Videoyu tampon ucuna atlata atlata sonuna kadar yükletir. */
  async function walkCapture(task, cap) {
    const v = cap.video();
    if (!v) throw new Error(L('Bu akışa bağlı video öğesi bulunamadı', 'Couldn’t find the video for this stream'));
    if (!isFinite(v.duration)) throw new Error(L('Canlı yayında menüdeki “Yakalanan kısmı indir” seçeneğini kullan', 'For live video, use “Download captured part” in the menu'));
    const was = { t: v.currentTime, muted: v.muted, paused: v.paused };
    v.muted = true;
    cap.busy = true;
    let last = -1, stall = Date.now();
    try {
      while (!task.stopped) {
        await task.gate();
        if (cap.full) { task.warn = L('Yakalama bellek sınırına ulaştı; dosya eksik olabilir. Sınırı ayarlardan artırabilirsin.', 'Capture reached its memory limit, so the file may be incomplete. You can raise the limit in Settings.'); break; }
        const rs = cap.covered(), dur = v.duration;
        const head = rs.find((r) => r[0] <= 0.6);
        const end = head ? head[1] : 0;
        task.done = Math.floor(end); task.total = Math.ceil(dur); task.note = L(`Yükleniyor: ${fmtTime(end)} / ${fmtTime(dur)}`, `Loading: ${fmtTime(end)} / ${fmtTime(dur)}`);
        if (end >= dur - 0.6) break;
        const have = cap.seconds();
        if (have > last + 0.05) { last = have; stall = Date.now(); }
        const idle = Date.now() - stall;
        if (idle > 45000) { task.warn = L('Video sonuna kadar yüklenemedi; yalnızca yakalanan bölüm kaydedildi. Sayfayı yenileyip yeniden deneyebilirsin.', 'The video didn’t load to the end, so only the captured part was saved. Reload the page to try again.'); break; }
        const target = Math.max(0, end - 0.5);
        if (Math.abs(v.currentTime - target) > 2.5 || idle > 6000) { v.currentTime = target; if (idle > 6000) await sleep(1500); }
        if (v.paused) v.play().catch(() => {});
        await Promise.race([sleep(350), task.stopP]);
      }
    } finally {
      cap.busy = false;
      v.currentTime = was.t;
      v.muted = was.muted;
      if (was.paused) v.pause();
    }
    task.done = task.total = 0;
  }

  /** Son çare: oynayan videoyu gerçek zamanlı kaydet (WebRTC, worker içi MSE vb.). */
  async function recordElement(task, v, sink, name, mime) {
    const stream = v.srcObject instanceof W.MediaStream ? v.srcObject : (v.captureStream || v.mozCaptureStream).call(v);
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8e6 });
    let chain = Promise.resolve();
    rec.ondataavailable = (e) => { chain = chain.then(async () => { const d = new Uint8Array(await e.data.arrayBuffer()); if (d.length) { task.addBytes(d.length); await sink.write(d); } }); };
    const ended = new Promise((r) => { rec.onstop = r; });
    task.live = true;
    rec.start(1000);
    v.addEventListener('ended', () => task.finishEarly(), { once: true });
    await Promise.race([task.stopP, ended]);
    if (rec.state !== 'inactive') rec.stop();
    await ended;
    await chain;
    if (task.signal.aborted) throw new AbortedError();
    await sink.close(name, mimeOf(name.split('.').pop()));
  }

  // ───────────────────────────── Yakalanan öğeler ─────────────────────────────
  const items = new Map();
  const childUrls = new Set();
  const VIDEO_EXT = /^(mp4|m4v|webm|mov|mkv|avi|flv|ogv|wmv|3gp|mpg|mpeg|f4v)$/;
  const typeOf = (url, ctype = '') => {
    const e = extOf(url);
    if (e === 'm3u8' || e === 'm3u' || /mpegurl/i.test(ctype)) return 'hls';
    if (e === 'mpd' || /dash\+xml/i.test(ctype)) return 'dash';
    if (VIDEO_EXT.test(e) || (/^video\//i.test(ctype) && !/mp2t|iso\.segment/i.test(ctype) && !/^(ts|m4s|cmf[va])$/.test(e))) return 'direct';
    return null;
  };
  function addItem(x) {
    if (!isHttp(x.url)) return;
    const key = x.url.split('#')[0];
    if (childUrls.has(key)) return;
    const old = items.get(key);
    if (old) {
      if (old.maybe && !x.maybe) { old.maybe = false; ui.changed(); }
      if (x.text && !old.text) { old.text = x.text; if (old.state !== 'ok') { old.state = 'new'; resolveItem(old); } }
      return;
    }
    if (items.size > 150) { const k = [...items].find(([, i]) => i.maybe) || [...items][0]; items.delete(k[0]); }
    const it = { key, state: 'new', title: document.title, page: location.href, referer: location.href, at: Date.now(), opt: 0, aud: 0, ...x };
    items.set(key, it);
    if (!IS_TOP && !it.maybe) { try { W.top.postMessage({ __videoYakalayici: 1, type: it.type, url: it.url, title: it.title, text: it.text?.slice(0, 1e6) }, '*'); } catch { /* üst çerçeveye ulaşılamıyor */ } }
    if (it.text) resolveItem(it);
    ui.changed();
  }
  if (IS_TOP) {
    W.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || d.__videoYakalayici !== 1 || !['hls', 'dash', 'direct'].includes(d.type) || !isHttp(d.url)) return;
      // Çerçevenin yalnızca kaynağı bilinir; Referer olarak o kullanılır.
      addItem({ type: d.type, url: d.url, text: typeof d.text === 'string' ? d.text : undefined, title: document.title || String(d.title || ''), referer: isHttp(e.origin) ? `${e.origin}/` : location.href, frame: isHttp(e.origin) ? new URL(e.origin).hostname : '', win: e.source });
    });
  }

  const codecName = (c) => (/avc[13]/.test(c) ? 'H.264' : /hvc1|hev1|dvh/.test(c) ? 'H.265' : /vp0?9/.test(c) ? 'VP9' : /av01/.test(c) ? 'AV1' : '');
  const optLabel = (o, dur) => [o.h ? `${o.h}p${o.fps > 31 ? Math.round(o.fps) : ''}` : o.bw ? `${Math.round(o.bw / 1000)} kbps` : L('Özgün kalite', 'Original quality'), codecName(o.codecs || ''), dur && (o.avg || o.bw) ? `~${fmtSize(((o.avg || o.bw) * dur) / 8)}` : ''].filter(Boolean).join(' · ');

  /** Manifesti okuyup kalite seçeneklerini, dosyalarda boyutu öğrenir. */
  function resolveItem(it) {
    if (it.state === 'ok') return Promise.resolve();
    if (it.state === 'loading') return it.promise;
    it.state = 'loading';
    it.error = '';
    return (it.promise = (async () => {
      try {
        if (it.type === 'direct') {
          const p = await probe(it.url, it.referer);
          if (/^text\/|json|mpegurl/.test(p.type) && !p.ranged) throw new Error(L('Adres bir video dosyası değil', 'The address isn’t a video file'));
          it.size = p.size;
        } else {
          const text = it.text || (await getText(it.url, { referer: it.referer }));
          if (it.type === 'hls') {
            if (!/^\s*#EXTM3U/.test(text)) throw new Error(L('Geçerli bir m3u8 değil', 'Not a valid m3u8'));
            const pl = parseM3U8(text, it.url);
            it.drm = pl.drm;
            if (pl.master) {
              for (const u of [...pl.variants, ...pl.audios]) if (u.url && u.url !== it.key) { childUrls.add(u.url); items.delete(u.url); }
              it.master = pl;
              const m = parseM3U8(await getText(pl.variants[0].url, { referer: it.referer }), pl.variants[0].url);
              Object.assign(it, { duration: m.duration, live: m.live, drm: pl.drm || m.drm });
              it.opts = pl.variants.map((v) => ({ ...v, label: optLabel(v, m.live ? 0 : m.duration) }));
            } else Object.assign(it, { duration: pl.duration, live: pl.live, opts: [{ url: it.url, label: L('Özgün kalite', 'Original quality') }] });
          } else {
            const mpd = parseMPD(text, it.url);
            Object.assign(it, { mpd, drm: mpd.drm, live: mpd.live, duration: mpd.duration });
            it.opts = mpd.videos.map((v) => ({ ...v, label: optLabel(v, mpd.duration) }));
          }
          const auds = it.mpd ? it.mpd.audios.map((a) => ({ ...a, name: [a.lang, `${Math.round(a.bw / 1000)} kbps`].filter(Boolean).join(' · ') })) : null;
          if (auds) it.audios = auds;
          if (it.mpd || it.master?.audios.length || it.type === 'hls') it.opts.push({ audioOnly: true, label: L('Yalnızca ses (M4A)', 'Audio only (M4A)') });
        }
        it.state = 'ok';
      } catch (e) { it.state = 'err'; it.error = e.message; }
      ui.changed();
    })());
  }
  /** Seçili kalite için kullanılabilir ses izleri */
  const audiosFor = (it) => {
    if (it.mpd) return it.audios;
    if (!it.master) return [];
    const o = it.opts[it.opt], g = o?.audioOnly ? it.master.variants[0].audio : o?.audio;
    return it.master.audios.filter((a) => a.group === g).sort((a, b) => b.def - a.def);
  };

  async function hlsSource(key, url, accept, referer) {
    const pl = parseM3U8(await getText(url, { referer }), url);
    if (pl.drm) throw new DrmError();
    return { key, url, segs: pl.segs, live: pl.live, target: pl.target, accept };
  }
  async function buildSources(it) {
    const o = it.opts[it.opt], auds = audiosFor(it), a = auds[it.aud] || auds[0];
    const V = new Set(['video']), A = new Set(['audio']), AV = new Set(['video', 'audio']);
    if (it.mpd) {
      const fresh = (r) => r.segs.map((s) => ({ ...s }));
      const s = o.audioOnly ? [] : [{ key: 'v', segs: fresh(o), accept: a ? V : AV }];
      if (a) s.push({ key: 'a', segs: fresh(a), accept: A });
      return s;
    }
    const sep = a?.url;
    if (o.audioOnly) return [await hlsSource('a', sep || (it.master ? it.master.variants[it.master.variants.length - 1].url : it.url), A, it.referer)];
    const list = [await hlsSource('v', o.url, sep ? V : AV, it.referer)];
    if (sep) list.push(await hlsSource('a', sep, A, it.referer));
    return list;
  }

  const titleFor = (it) => safeName(it.page === location.href ? document.title : it.title);
  /** Her indirme bu kapıdan geçer: hedefi seçer, görevi açar, hatayı kullanıcıya gösterir. */
  async function launch(name, toDisk, run, el) {
    let sink = new BlobSink();
    if (toDisk) {
      try { sink = await FileSink.pick(name); } catch (e) {
        if (e.name === 'AbortError') return;
        ui.toast(L('Bu çerçevede kayıt yeri seçilemiyor; İndirilenler klasörüne kaydedilecek.', 'You can’t choose a location in this frame. The file will go to your Downloads folder.'));
      }
    }
    const task = new Task(name);
    task.el = el ? new WeakRef(el) : null;
    ui.changed();
    try {
      await run(task, sink);
      task.status = 'done';
    } catch (e) {
      await sink.abort();
      task.status = e instanceof AbortedError ? 'cancel' : 'err';
      if (task.status === 'err') { task.note = e.message; console.warn('[Video Yakalayıcı]', e); }
    }
    task.endedAt = Date.now();
    ui.changed();
    return task;
  }
  async function download(it, toDisk, el = videoOf(it)) {
    if (it.type === 'mse') return launch(`${safeName(document.title)}.${it.mimes.some((m) => /^video/.test(m)) ? 'mp4' : 'm4a'}`, toDisk, (t, s) => downloadCapture(t, it, s, t.title), el);
    if (it.type === 'blob') { saveBlob(it.blob, `${safeName(document.title)}.${(it.blob.type.split('/')[1] || 'mp4').split(';')[0]}`); return undefined; }
    if (it.type === 'record') {
      const mime = ['video/mp4;codecs="avc1.42E01E,mp4a.40.2"', 'video/webm;codecs="vp9,opus"', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
      return launch(`${safeName(document.title)}.${mime.includes('mp4') ? 'mp4' : 'webm'}`, toDisk, (t, s) => recordElement(t, it.el, s, t.title, mime), it.el);
    }
    if (it.type === 'direct') {
      const e = extOf(it.url);
      return launch(`${titleFor(it)}.${VIDEO_EXT.test(e) || /^(mp3|m4a|ogg|opus|wav|flac|aac)$/.test(e) ? e : 'mp4'}`, toDisk, (t, s) => downloadDirect(t, it.url, s, t.title, it.referer), el);
    }
    if (it.state !== 'ok') { await resolveItem(it); if (it.state !== 'ok') return ui.toast(it.error); }
    if (it.drm) return ui.toast(new DrmError().message);
    if (it.type === 'dash' && it.live) return ui.toast(L('Canlı DASH yayını için videonun menüsünde Diğer → “Yakalanan kısmı indir” seçeneğini kullan.', 'For live DASH, use More → “Download captured part” in the video’s menu.'));
    const o = it.opts[it.opt];
    const name = `${titleFor(it)}${o.h ? ` [${o.h}p]` : ''}.${o.audioOnly ? 'm4a' : 'mp4'}`;
    return launch(name, toDisk, async (t, s) => downloadStreams(t, await buildSources(it), s, t.title, it.referer), el);
  }
  function grabAll(cap, el = cap.video()) {
    const audio = !cap.mimes.some((m) => /^video/.test(m));
    return launch(`${safeName(document.title)}.${audio ? 'm4a' : 'mp4'}`, settings.askWhere, async (t, s) => { await walkCapture(t, cap); await downloadCapture(t, cap, s, t.title); }, el);
  }

  // ── Hangi kayıt hangi videoya ait? ──
  const srcItem = (v) => { for (const u of [v.currentSrc, v.src, ...[...v.querySelectorAll('source')].map((s) => s.src)]) { const i = u && items.get(u.split('#')[0]); if (i) return i; } return null; };
  /** Manifestin süresi ve en-boy oranı bu videoyla uyuşuyor mu? */
  function fits(it, v) {
    if (it.maybe || it.frame || it.state !== 'ok' || !it.opts || v.localName !== 'video') return false;
    if (it.live ? isFinite(v.duration) : !(Math.abs(v.duration - it.duration) < 0.5)) return false;
    const o = it.opts[0];
    return !o.w || !o.h || !v.videoWidth || Math.abs((o.w / o.h) / (v.videoWidth / v.videoHeight) - 1) < 0.04;
  }
  /** Birden çok aday varsa tahmin etmez, null döner: yanlış video indirmektense oynatıcı akışı kullanılır. */
  function streamItem(v) {
    const c = [...items.values()].filter((i) => fits(i, v));
    return c.length === 1 && media().filter((x) => fits(c[0], x)).length === 1 ? c[0] : null;
  }
  const itemOf = (v) => srcItem(v) || streamItem(v);
  function videoOf(it) {
    if (it.type === 'mse') return it.video();
    if (it.type === 'record') return it.el;
    return media().find((v) => itemOf(v) === it) || null;
  }
  /** Videonun üstündeki düğme: panel açmadan, o videoyu en yüksek kalitede indirir. */
  async function quickDownload(v) {
    scanDom();
    let it = srcItem(v);
    if (!it) {
      await Promise.race([sleep(8000), Promise.all([...items.values()].filter((i) => !i.maybe && (i.state === 'new' || i.state === 'loading')).slice(0, 20).map(resolveItem))]);
      it = streamItem(v);
    }
    const cap = mseList.find((c) => c.bytes && c.video() === v);
    if (cap?.drm || it?.drm) return ui.toast(new DrmError().message);
    if (it) return download(it, settings.askWhere, v);
    if (cap) return isFinite(v.duration) ? grabAll(cap, v) : download(cap, settings.askWhere, v);
    const rec = recordItems.get(v);
    if (rec) { ui.toast(L('Bu video gerçek zamanlı kaydediliyor. Bitirmek için düğmeye yeniden bas.', 'Recording this video in real time. Click the button again to finish.')); return download(rec, settings.askWhere, v); }
    return ui.toast(L('Video henüz yüklenmedi. Oynatıp yeniden dene.', 'The video hasn’t loaded yet. Play it and try again.'));
  }

  // ───────────────────────────── Sayfa kancaları ─────────────────────────────
  const mseActive = () => mseList.some((c) => c.buffers.length);
  const LINK_RE = /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mpd|mp4|webm|m4v|mov)(?:\?[^\s"'<>\\]*)?(?=["'\s<>\\]|$)/gi;
  function scanText(text) {
    if (text.length > 6e6 || !/\.(m3u8|mpd|mp4|webm|m4v|mov)/i.test(text)) return;
    const flat = text.replace(/\\u002f/gi, '/').replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/&amp;/g, '&');
    let n = 0;
    for (const m of flat.matchAll(LINK_RE)) { if (++n > 40) break; const t = typeOf(m[0]); if (t) addItem({ type: t, url: m[0], maybe: true }); }
  }
  function sniffBody(url, text) {
    const head = text.slice(0, 500);
    if (/^\s*#EXTM3U/.test(head)) addItem({ type: 'hls', url, text });
    else if (/<MPD[\s>]/.test(head) || (/^\s*<\?xml/.test(head) && /<MPD[\s>]/.test(text.slice(0, 3000)))) addItem({ type: 'dash', url, text });
    else if (/^\s*[[{]/.test(head)) scanText(text);
  }
  const TEXTY = /mpegurl|dash\+xml|json|text\/(plain|xml)|application\/(xml|octet-stream)|^$/i;
  function seen(url, ctype, status) {
    const t = typeOf(url, ctype);
    if (t === 'direct' && (mseActive() || status === 404)) return; // MSE oynatıcısının parçaları
    if (t === 'direct') addItem({ type: t, url });
  }
  function hookNetwork() {
    wrap(W, 'fetch', (f, self, args) => {
      const p = Reflect.apply(f, self, args);
      p.then((r) => {
        const ct = r.headers.get('content-type') || '', url = r.url || absUrl(String(args[0]?.url || args[0]));
        if (!r.ok || !url) return;
        const t = typeOf(url, ct), len = +r.headers.get('content-length') || 0;
        if (t === 'hls' || t === 'dash' || (/json|text\/plain|xml/i.test(ct) && len < 6e6)) r.clone().text().then((x) => sniffBody(url, x)).catch(() => {});
        else seen(url, ct, r.status);
      }).catch(() => {});
      return p;
    });
    const XP = W.XMLHttpRequest?.prototype;
    wrap(XP, 'open', (f, self, args) => {
      const out = Reflect.apply(f, self, args);
      try {
        self.addEventListener('load', () => {
          try {
            const url = self.responseURL || absUrl(String(args[1])), ct = self.getResponseHeader('content-type') || '';
            if (self.status >= 400 || !url) return;
            const rt = self.responseType;
            if (rt === '' || rt === 'text') { if (TEXTY.test(ct) || typeOf(url, ct)) sniffBody(url, self.responseText); }
            else if (rt === 'json') { if (self.response) scanText(JSON.stringify(self.response)); }
            else if (rt === 'arraybuffer' && self.response) {
              const b = new Uint8Array(self.response, 0, Math.min(400, self.response.byteLength));
              if (tag4(b, 0) === '#EXT' || typeOf(url, ct) === 'dash') sniffBody(url, new TextDecoder().decode(self.response));
              else seen(url, ct, self.status);
            } else seen(url, ct, self.status);
          } catch { /* yoksay */ }
        });
      } catch { /* yoksay */ }
      return out;
    });
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) {
          const t = typeOf(e.name);
          if (t === 'hls' || t === 'dash') addItem({ type: t, url: e.name });
          else if (t === 'direct' && (e.initiatorType === 'video' || e.initiatorType === 'audio' || !mseActive())) seen(e.name, '', e.responseStatus);
        }
      }).observe({ type: 'resource', buffered: true });
    } catch { /* desteklenmiyor */ }
  }

  // ── DOM taraması ──
  const shadowRoots = new Set();
  wrap(W.Element.prototype, 'attachShadow', (f, self, args) => { const r = Reflect.apply(f, self, args); shadowRoots.add(new WeakRef(r)); scheduleScan(); return r; });
  const roots = () => { const out = [document]; for (const w of shadowRoots) { const r = w.deref(); if (!r) shadowRoots.delete(w); else if (r.host.isConnected) out.push(r); } return out; };
  const extraMedia = new Set(); // DOM'a eklenmeden oynatılan öğeler
  const media = () => [...new Set([...roots().flatMap((r) => [...r.querySelectorAll('video,audio')]), ...extraMedia])];
  const recordItems = new WeakMap();
  function scanDom() {
    for (const v of media()) {
      for (const u of [v.currentSrc, v.src, ...[...v.querySelectorAll('source')].map((s) => s.src)]) {
        if (isHttp(u)) addItem({ type: typeOf(u) || 'direct', url: u, el: new WeakRef(v) });
        else if (blobUrls.has(u) && !items.has(u)) { items.set(u, { key: u, type: 'blob', blob: blobUrls.get(u), state: 'ok', title: document.title, at: Date.now(), size: blobUrls.get(u).size }); ui.changed(); }
      }
      const opaque = v.srcObject || (/^blob:/.test(v.currentSrc) && !blobUrls.has(v.currentSrc));
      if (opaque && v.localName === 'video' && v.readyState >= 2 && !recordItems.has(v) && !mseList.some((c) => c.bytes && c.video() === v)) { recordItems.set(v, { key: `rec:${++mseSeq}`, type: 'record', el: v, state: 'ok' }); ui.changed(); }
    }
    for (const m of document.querySelectorAll('meta[property^="og:video"],meta[name="twitter:player:stream"]')) { const t = typeOf(m.content); if (t) addItem({ type: t, url: absUrl(m.content), maybe: true }); }
    for (const a of document.querySelectorAll('a[href]')) { const t = typeOf(a.href); if (t) addItem({ type: t, url: a.href, title: a.textContent.trim() || document.title, page: '', maybe: true }); }
  }
  let scanTimer = 0;
  function scheduleScan() { if (!scanTimer) scanTimer = setTimeout(() => { scanTimer = 0; scanDom(); }, 600); }
  const scanScripts = () => { for (const s of document.querySelectorAll('script:not([src])')) scanText(s.textContent); };

  // ───────────────────────────── Arayüz ─────────────────────────────
  const CSS = `
:host{all:initial}
*{box-sizing:border-box;margin:0}
.r{--fg:#f4f6f8;--mut:#a9b2bd;--line:#ffffff1f;--hov:#ffffff1a;--ac:#5fe3b3;--err:#ff8f86;--glass:#14171cd9;font:12.5px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--fg)}
button,select,input{font:inherit;color:inherit}
button{cursor:pointer;border:0;background:none;padding:0}
button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid var(--ac);outline-offset:-2px}
svg{display:block;width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
.glass{background:var(--glass);-webkit-backdrop-filter:blur(14px) saturate(1.4);backdrop-filter:blur(14px) saturate(1.4);border:1px solid var(--line);box-shadow:0 4px 18px #0005}
.pin{position:absolute;left:0;top:0;transform-origin:0 0;z-index:2147483646}
.cap{display:flex;height:36px;border-radius:12px}
.pin .cap{transition:opacity .15s}
.pin.idle:not(:hover,:focus-within,.open) .cap{opacity:.55}
.go{position:relative;display:grid;place-items:center;width:38px;border-radius:11px 0 0 11px}
.more{display:grid;place-items:center;width:22px;border-radius:0 11px 11px 0;color:var(--mut)}
.more svg{width:13px;height:13px;stroke-width:2.2;transition:transform .15s}
.more[aria-expanded=true] svg{transform:rotate(180deg)}
.go:hover,.more:hover{background:var(--hov);color:var(--fg)}
.go .a{transition:transform .18s}.go:hover .a{transform:translateY(1.5px)}
.go .ring{position:absolute;inset:3px 4px;width:30px;height:28px;stroke:var(--ac);stroke-width:2;transform:rotate(-90deg)}
.go .ring circle:first-child{stroke:var(--line)}
.go .ring circle:last-child{transition:stroke-dashoffset .3s}
.busy .go>svg:first-child{width:14px;height:14px}
.spin .ring{animation:s 1s linear infinite}
.ok .go{color:var(--ac)}.bad .go{color:var(--err)}
@keyframes s{to{transform:rotate(270deg)}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}.spin .ring{animation-duration:3s}}
.menu{position:absolute;right:0;top:42px;width:212px;padding:5px;border-radius:12px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}
.menu.up{top:auto;bottom:42px}
.dock{position:fixed;right:14px;bottom:14px;transform:scale(var(--k,1));transform-origin:100% 100%;z-index:2147483647}
.dock .cap{width:38px;justify-content:center;margin-left:auto}
.dock .go{border-radius:11px}
.dock .menu{top:auto;bottom:42px;width:236px;max-height:min(300px,70vh)}
.dock .menu.panel{width:min(318px,calc(100vw - 28px));max-height:min(420px,70vh);padding-top:0}
.top{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:8px;margin:0 -5px;padding:8px 8px 6px 13px;background:#1c2026}
.top b{flex:1;font-weight:600}.top button{width:24px;height:24px;border-radius:7px;color:var(--mut)}.top button:hover{background:var(--hov);color:var(--fg)}
.card{display:grid;grid-template-columns:96px minmax(0,1fr) auto;gap:0 9px;align-items:center;padding:5px;border-radius:9px}
.card:hover,.card.cur{background:var(--hov)}
.card .sub{grid-column:1/-1;margin-top:4px}
.card .cap{height:32px;box-shadow:none;border:0;background:none}
.card .go{width:32px;border-radius:9px}.card .go .ring{inset:1px}
.th{position:relative;width:96px;height:54px;border-radius:7px;overflow:hidden;background:#000;color:var(--mut)}
.th canvas,.th img{width:100%;height:100%;object-fit:contain;display:block}
.th svg{position:absolute;inset:0;margin:auto}
.th i{position:absolute;right:3px;bottom:3px;padding:0 4px;border-radius:4px;background:#000c;color:#fff;font:600 10.5px/15px system-ui}
.name{font-weight:500;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}
.meta{font-size:11px;color:var(--mut);font-variant-numeric:tabular-nums}
.mark{position:absolute;left:0;top:0;z-index:2147483645;pointer-events:none;border:3px solid var(--ac);border-radius:8px;box-shadow:0 0 0 2px #0008,0 0 0 9999px #0006}
.i{display:flex;align-items:baseline;gap:8px;width:100%;padding:6px 8px;border-radius:7px;text-align:left}
.i b{flex:1;min-width:0;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.i small,.n{font-size:11px;color:var(--mut);font-variant-numeric:tabular-nums}
.i small{white-space:nowrap}
button.i:hover,label.i:hover{background:var(--hov)}
label.i{cursor:pointer;align-items:center}
.n{padding:4px 8px 6px;overflow-wrap:anywhere}.n.bad{color:var(--err)}
hr{border:0;border-top:1px solid var(--line);margin:4px 8px}
.bar{height:3px;border-radius:2px;background:var(--line);margin:2px 8px 4px;overflow:hidden}.bar i{display:block;height:100%;background:var(--ac)}
.act{display:flex;gap:2px;padding-bottom:2px}.act button{flex:1;padding:5px 6px;border-radius:7px}.act button:hover{background:var(--hov)}
input[type=checkbox]{accent-color:var(--ac);margin:0}
input[type=number]{width:62px;border:1px solid var(--line);border-radius:6px;background:#0004;padding:2px 5px}
select{width:100%;border:1px solid var(--line);border-radius:7px;background:#23272e;padding:4px 6px}
.toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%) scale(var(--k,1));transform-origin:50% 100%;z-index:2147483647;padding:8px 13px;border-radius:11px;width:max-content;max-width:min(340px,90vw)}
[hidden]{display:none!important}`;
  // innerHTML kullanılmaz: Trusted Types uygulayan sitelerde (ör. YouTube) hata verir.
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) { if (k in el) el[k] = v; else el.setAttribute(k, v); }
    el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false && x !== ''));
    return el;
  }
  const svgEl = (tag, attrs, ...kids) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); e.append(...kids); return e; };
  const ICONS = {
    down: [['M12 3.5v11', 'M7.5 10.2 12 14.7l4.5-4.5'], ['M4.5 15.5v1.8a3.2 3.2 0 0 0 3.2 3.2h8.6a3.2 3.2 0 0 0 3.2-3.2v-1.8']],
    ok: [[], ['M5 12.8l4.6 4.6L19.2 7.4']], bad: [[], ['M12 5.5v8.2', 'M12 18.2v.01']], stop: [[], ['M8.5 7h7A1.5 1.5 0 0 1 17 8.5v7a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 15.5v-7A1.5 1.5 0 0 1 8.5 7z']],
    play: [[], ['M8.5 6.2v11.6a.6.6 0 0 0 .9.5l9-5.8a.6.6 0 0 0 0-1l-9-5.8a.6.6 0 0 0-.9.5z']],
    chev: [[], ['M6 9.5l6 6 6-6']],
  };
  const icon = (name) => svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svgEl('g', { class: 'a' }, ...ICONS[name][0].map((d) => svgEl('path', { d }))), ...ICONS[name][1].map((d) => svgEl('path', { d })));
  const RING = 2 * Math.PI * 13;
  const ring = () => svgEl('svg', { class: 'ring', viewBox: '0 0 30 28', 'aria-hidden': 'true' }, svgEl('circle', { cx: 15, cy: 14, r: 13 }), svgEl('circle', { cx: 15, cy: 14, r: 13, 'stroke-dasharray': RING }));
  const setRing = (el, p) => { const c = el.querySelector('.ring circle:last-child'); if (c) c.setAttribute('stroke-dashoffset', RING * (1 - Math.min(1, Math.max(0.03, p)))); };

  /** Öğeyi, sayfa ve iç kaydırma alanları kaysa da verilen konumda tutar (px sapma ölçülüp düzeltilir). */
  function placeAt(el, x, y) {
    const b = el.getBoundingClientRect();
    const dx = x - b.left, dy = y - b.top;
    if (Math.abs(dx) > 0.5) el.style.left = `${(el._x = (el._x || 0) + dx)}px`;
    if (Math.abs(dy) > 0.5) el.style.top = `${(el._y = (el._y || 0) + dy)}px`;
  }
  /** Videonun gerçekten görünen dikdörtgeni; iç kaydırma alanlarının dışında kalan kısım sayılmaz. */
  function visibleRect(v) {
    const r = v.getBoundingClientRect();
    let l = Math.max(0, r.left), t = Math.max(0, r.top), R = Math.min(document.documentElement.clientWidth || innerWidth, r.right), B = Math.min(innerHeight, r.bottom);
    for (let p = v.parentElement || v.getRootNode().host; p && p !== document.body && p !== document.documentElement; p = p.parentElement || p.getRootNode().host) {
      if (getComputedStyle(p).overflow === 'visible') continue;
      const c = p.getBoundingClientRect();
      l = Math.max(l, c.left); t = Math.max(t, c.top); R = Math.min(R, c.right); B = Math.min(B, c.bottom);
    }
    return { w: R - l, h: B - t, left: l, top: t };
  }
  const parentOf = (n) => n.parentElement || n.getRootNode().host;
  /** Noktada videoyu örten sabit/yapışkan sayfa öğesinin (başlık çubuğu, açılır pencere) alt kenarı; örten yoksa null. Oynatıcının kendi katmanları sayılmaz. */
  function coverBottom(v, x, y, own) {
    const hit = document.elementsFromPoint(x, y).find((n) => n !== own);
    if (!hit) return null;
    const line = new Set();
    for (let p = v; p; p = parentOf(p)) line.add(p);
    for (let p = hit; p && !line.has(p); p = parentOf(p)) if (/fixed|sticky/.test(getComputedStyle(p).position)) return Math.max(hit.getBoundingClientRect().bottom, p.getBoundingClientRect().bottom);
    return null;
  }
  /** Küçültülmüş bir çerçevede (tasarım önizlemesi gibi) arayüzün ekranda normal boyda görünmesi için gereken büyütme. Farklı kökenden çerçevenin ölçeği okunamaz; orada 1 döner. */
  function frameZoom() {
    let s = 1;
    try { for (let w = W, f; (f = w.frameElement); w = w.parent) if (f.offsetWidth) s *= f.getBoundingClientRect().width / f.offsetWidth; } catch { /* farklı köken */ }
    return s > 0 && s < 0.9 ? Math.min(5, 1 / s) : 1;
  }
  const shellQuote = (s) => `'${s.replace(/'/g, "'\\''")}'`;
  const fileOf = (u) => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop()) || new URL(u).hostname; } catch { return u; } };

  // Arayüz: videonun üstündeki düğme (pin) ve menüsü, yalnızca indirme sürerken görünen
  // köşe düğmesi (dock) ve Tampermonkey menüsünden açılan küçük resimli panel.
  const ui = {
    ready: false, pins: new Map(), waiting: new Set(), hoverEl: null, raf: 0, timer: 0,
    menuFor: null, view: 'main', dockOpen: null, panelFor: null, markEl: null, cards: new WeakMap(),
    changed() { if (this.ready && !this.timer) this.timer = setTimeout(() => { this.timer = 0; this.render(); }, 150); },
    init() {
      if (this.ready || !document.documentElement) return;
      this.host = h('div', {});
      this.host.style.cssText = 'all:initial!important;position:static!important';
      const root = this.host.attachShadow({ mode: 'closed' });
      try { const s = new CSSStyleSheet(); s.replaceSync(CSS); root.adoptedStyleSheets = [s]; } catch { root.append(h('style', { textContent: CSS })); }
      this.dockGo = h('button', { className: 'go', title: L('İndirmeler', 'Downloads'), ariaLabel: L('İndirmeler', 'Downloads'), onclick: () => { this.dockOpen = this.dockOpen === 'tasks' ? null : 'tasks'; this.highlight(null); this.render(); } }, icon('down'), ring());
      this.dockMenu = h('div', { className: 'menu glass', hidden: true });
      this.dock = h('div', { className: 'dock busy', hidden: true }, this.dockMenu, h('div', { className: 'cap glass' }, this.dockGo));
      this.mark = h('div', { className: 'mark', hidden: true });
      this.wrap = h('div', { className: 'r' }, this.mark, this.dock);
      root.append(this.wrap);
      this.root = root;
      // Sayfanın kısayolları menüde yazarken tetiklenmesin.
      for (const ev of ['keydown', 'keyup', 'keypress']) root.addEventListener(ev, (e) => { if (ev === 'keydown' && e.key === 'Escape') { this.dockOpen = null; this.highlight(null); this.closeMenus(); this.render(); } e.stopPropagation(); });
      document.addEventListener('pointerdown', (e) => { if (e.target !== this.host) this.closeMenus(); }, true);
      document.documentElement.append(this.host);
      this.ready = true;
      setInterval(() => {
        if (!this.host.isConnected) document.documentElement.append(this.host); // SPA'lar gövdeyi silebilir
        if (this.menuFor || this.dockOpen || tasks.some((t) => t.active)) this.render();
      }, 500);
    },
    /** Açılır menüleri kapatır; panel, kullanıcı ✕ ile kapatana dek açık kalır. */
    closeMenus() { if (!this.menuFor && !this.panelFor && this.dockOpen !== 'tasks') return; this.menuFor = this.panelFor = null; if (this.dockOpen === 'tasks') this.dockOpen = null; this.render(); },
    toast(msg) { this.init(); const t = h('div', { className: 'toast glass', role: 'status' }, msg); this.wrap.append(t); setTimeout(() => t.remove(), 5000); },
    openPanel() {
      this.init();
      this.menuFor = null;
      this.dockOpen = 'panel';
      scanDom();
      scanScripts();
      this.render();
      // Sayfada o an görünen videonun kartını öne getir.
      const v = this.pageVideos().find((x) => { const r = visibleRect(x); return r.w > 60 && r.h > 60; });
      this.cards.get(v)?.scrollIntoView({ block: 'nearest' });
    },
    pageVideos: () => media().filter((v) => v.localName === 'video' && v.isConnected && (v.readyState > 0 || v.currentSrc || v.src || v.srcObject || srcItem(v))),
    /** Videoyu (ya da içinde bulunduğu iframe'i) sayfada çerçeveler. */
    highlight(el, ms) { clearTimeout(this.markTimer); this.markEl = el; if (ms) this.markTimer = setTimeout(() => this.highlight(null), ms); this.track(); },
    show(el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); this.highlight(el, 2200); },

    // ── Satır yapı taşları ──
    row(label, sub, onclick, title) { return h('button', { className: 'i', title: title || '', onclick }, h('b', {}, label), h('small', {}, sub || '')); },
    note(text, bad) { return h('div', { className: bad ? 'n bad' : 'n' }, text); },
    /** İmza değişmediyse içerik yeniden kurulmaz; açık seçim kutusu ve odak korunur. */
    fill(el, sig, build) { if (el._sig !== sig) { el._sig = sig; el.replaceChildren(...build().flat().filter(Boolean)); } },
    pick(fn) { return () => { this.closeMenus(); Promise.resolve(fn()).then((t) => { if (t?.status === 'err') this.toast(t.note); }); }; },
    links(it) {
      return [this.row(L('Bağlantıyı kopyala', 'Copy link'), '', () => { GM_setClipboard(it.url); this.toast(L('Bağlantı kopyalandı', 'Link copied')); }),
        this.row(L('yt-dlp komutunu kopyala', 'Copy yt-dlp command'), '', () => { GM_setClipboard(`yt-dlp --referer ${shellQuote(it.referer)} -- ${shellQuote(it.url)}`); this.toast(L('Komut kopyalandı', 'Command copied')); })];
    },
    /** Kalite satırları; aynı çözünürlük ve kodekten yalnızca en iyisi gösterilir. */
    options(it, v) {
      if (it.type === 'direct' || it.type === 'blob') return [this.row(L('Özgün dosya', 'Original file'), [extOf(it.url || '').toUpperCase(), fmtSize(it.size)].filter(Boolean).join(' · '), this.pick(() => download(it, settings.askWhere, v)))];
      const best = new Set();
      return it.opts.map((o, i) => {
        const [name, ...rest] = o.audioOnly ? [L('Yalnızca ses', 'Audio only'), 'M4A'] : o.label.split(' · ');
        const k = `${name}${rest[0]}`;
        if (best.has(k)) return null;
        best.add(k);
        return this.row(name, it.live ? L('canlı', 'live') : rest.join(' · '), this.pick(() => download({ ...it, opt: i }, settings.askWhere, v)));
      });
    },
    taskView(t) {
      const live = t.live, pct = t.total && !live ? Math.min(100, (t.done / t.total) * 100) : 0;
      const box = (t.box ||= h('div', {}));
      this.fill(box, [t.status, t.warn, live, t.stopped].join('|'), () => [
        h('div', { className: 'i', title: t.title }, h('b', {}, t.title), h('small', {})),
        t.active && !live && h('div', { className: 'bar' }, h('i', {})),
        h('div', { className: t.status === 'err' ? 'n bad' : 'n' }),
        t.warn && this.note(t.warn),
        t.active && !t.stopped && h('div', { className: 'act' },
          live ? h('button', { onclick: () => t.finishEarly() }, L('Bitir ve kaydet', 'Finish and save')) : t.status === 'pause' ? h('button', { onclick: () => t.resume() }, L('Devam', 'Resume')) : h('button', { onclick: () => t.pause() }, L('Duraklat', 'Pause')),
          t.status === 'pause' && t.done ? h('button', { title: L('Şu ana kadar ineni kaydet', 'Save what has downloaded so far'), onclick: () => t.finishEarly() }, L('Kaydet', 'Save')) : null,
          h('button', { onclick: () => t.cancel() }, L('İptal', 'Cancel'))),
        !t.active && h('div', { className: 'act' }, h('button', { onclick: () => { tasks.splice(tasks.indexOf(t), 1); this.render(); } }, L('Kapat', 'Close'))),
      ]);
      box.querySelector('small').textContent = pct ? L(`%${Math.floor(pct)}`, `${Math.floor(pct)}%`) : '';
      const bar = box.querySelector('.bar i');
      if (bar) bar.style.width = `${pct}%`;
      const left = t.status === 'run' && t.done > 2 && pct ? ((Date.now() - t.started) / t.done) * (t.total - t.done) / 1000 : 0;
      box.querySelector('.n').textContent = [t.status === 'pause' && !t.note ? L('Duraklatıldı', 'Paused') : '', fmtSize(t.bytes), t.status === 'run' && t.speed ? L(`${fmtSize(t.speed)}/sn`, `${fmtSize(t.speed)}/s`) : '', left > 1 ? L(`${fmtTime(left)} kaldı`, `${fmtTime(left)} left`) : '', t.note].filter(Boolean).join(' · ') || L('Hazırlanıyor…', 'Preparing…');
      return box;
    },
    settingsRows(back) {
      const num = (k, label, min, max) => h('label', { className: 'i' }, h('b', {}, label), h('input', { type: 'number', min, max, value: settings[k], onchange: (e) => { settings[k] = Math.min(max, Math.max(min, Math.round(+e.target.value) || DEFAULTS[k])); e.target.value = settings[k]; saveSettings(); } }));
      return [this.row(L('‹ Geri', '‹ Back'), '', back), num('threads', L('Paralel parça', 'Parallel segments'), 1, 16), num('mseLimitMB', L('Akış belleği (MB)', 'Stream memory (MB)'), 100, 8192),
        this.check('mse', L('Oynatıcı akışını yakala', 'Capture player stream'), L('Sayfa yenilenince geçerli olur', 'Takes effect after you reload the page')),
        this.row(L('Bu sitede kapat', 'Disable on this site'), '', () => { settings.disabled.push(HOST); saveSettings(); location.reload(); }, L('Tampermonkey menüsünden yeniden açılır', 'Turn it back on from the Tampermonkey menu'))];
    },
    check(k, label, title) { return h('label', { className: 'i', title: title || '' }, h('b', {}, label), h('input', { type: 'checkbox', checked: settings[k], onchange: (e) => { settings[k] = e.target.checked; saveSettings(); } })); },

    // ── Videonun menüsü ──
    paintMenu(menu, v) {
      const t = this.taskOf(v);
      if (t && t.status !== 'done') { this.fill(menu, `task${t.started}`, () => [this.taskView(t)]); this.taskView(t); return; }
      const go = (view) => () => { this.view = view; this.render(); };
      if (this.view === 'set') { this.fill(menu, 'set', () => this.settingsRows(go('more'))); return; }
      const it = itemOf(v), cap = mseList.find((c) => c.bytes && c.video() === v), rec = recordItems.get(v);
      const busy = [...items.values()].some((i) => !i.maybe && i.state === 'loading');
      const maybe = it ? [] : [...items.values()].filter((i) => fits(i, v));
      const now = v.videoHeight ? `${v.videoHeight}p` : '';
      if (this.view === 'more') {
        this.fill(menu, ['more', it?.key, cap?.key, maybe.length, !!rec].join('|'), () => [
          this.row(L('‹ Geri', '‹ Back'), '', go('main')),
          ...(it?.url ? this.links(it) : []),
          it && cap && isFinite(v.duration) && this.row(L('Oynatıcı akışından indir', 'Download player stream'), now, this.pick(() => grabAll(cap, v)), L('Bağlantı çalışmazsa kullan', 'Use this if the link doesn’t work')),
          cap && this.row(L('Yakalanan kısmı indir', 'Download captured part'), '', this.pick(() => download(cap, settings.askWhere, v))),
          ...maybe.flatMap((i) => [this.note(L(`Bu videoya ait olabilir: ${fileOf(i.url)}`, `Might belong to this video: ${fileOf(i.url)}`)), ...this.options(i, v)]),
          this.row(L('Ayarlar', 'Settings'), '›', go('set')),
        ]);
        return;
      }
      const auds = it?.opts ? audiosFor(it) : [];
      this.fill(menu, ['main', it?.key, it?.state, it?.size, it?.drm, cap?.key, cap?.drm, !!rec, busy, now].join('|'), () => {
        const out = [];
        if (it?.drm || cap?.drm) out.push(this.note(new DrmError().message, true));
        else if (it && (it.opts || it.type === 'direct' || it.type === 'blob')) out.push(...this.options(it, v));
        else if (busy) out.push(this.note(L('Kaliteler okunuyor…', 'Loading qualities…')));
        else if (cap) out.push(isFinite(v.duration) ? this.row(L('Şu anki kalite', 'Current quality'), now, this.pick(() => grabAll(cap, v)), L('Kaliteyi değiştirmek için önce oynatıcıdan seç', 'To change the quality, choose it in the player first')) : this.row(L('Yakalanan kısmı indir', 'Download captured part'), now, this.pick(() => download(cap, settings.askWhere, v))));
        else if (rec) out.push(this.row(L('Kaydı başlat', 'Start recording'), L('gerçek zamanlı', 'real time'), this.pick(() => download(rec, settings.askWhere, v))));
        else out.push(this.note(L('Video henüz yüklenmedi. Oynatınca seçenekler burada çıkar.', 'The video hasn’t loaded yet. Play it to see the options here.')));
        if (auds.length > 1) out.push(h('div', { className: 'i' }, h('select', { ariaLabel: L('Ses izi', 'Audio track'), onchange: (e) => { it.aud = +e.target.value; } }, auds.map((a, i) => h('option', { value: i, selected: i === it.aud }, L(`Ses: ${a.name}`, `Audio: ${a.name}`))))));
        out.push(h('hr', {}), this.check('askWhere', L('Kayıt yerini sor', 'Ask where to save'), L('Doğrudan diske yazar; 1–2 GB üstü videolar için önerilir', 'Writes straight to disk. Recommended for videos over 1–2 GB')), this.row(L('Diğer', 'More'), '›', go('more')));
        return out;
      });
    },
    /** Köşe menüsü: süren indirmeler ya da eşleşmeyen bağlantılar */
    paintDock() {
      const list = tasks.filter((t) => t.active || t.status === 'err');
      if (this.dockOpen === 'tasks' && !list.length) this.dockOpen = null;
      const act = list.filter((t) => t.active), sized = act.filter((t) => t.total && !t.live);
      this.dock.hidden = !this.dockOpen && (!IS_TOP || !list.length);
      this.dock.lastChild.hidden = !IS_TOP || !list.length;
      this.dockMenu.className = this.dockOpen === 'panel' ? 'menu panel glass' : 'menu glass';
      this.dockMenu.style.bottom = this.dock.lastChild.hidden ? '0' : '';
      this.dock.className = `dock ${act.length && !sized.length ? 'busy spin' : 'busy'}`;
      setRing(this.dockGo, sized.length ? sized.reduce((s, t) => s + t.done / t.total, 0) / sized.length : 0.25);
      this.dockMenu.hidden = !this.dockOpen;
      if (this.dockOpen === 'tasks') { this.fill(this.dockMenu, `t${list.map((t) => t.started + t.title)}`, () => list.map((t) => this.taskView(t))); list.forEach((t) => this.taskView(t)); }
      if (this.dockOpen === 'panel') this.paintPanel(list);
    },
    // ── Panel: sayfadaki videolar, sayfadaki sırayla ──
    paintPanel(running) {
      this.resolveNew();
      const vids = this.pageVideos(), linked = new Set(vids.map(itemOf).filter(Boolean));
      const rest = [...items.values()].filter((i) => !linked.has(i)).sort((a, b) => !!a.maybe - !!b.maybe || b.at - a.at).slice(0, 40);
      const loose = running.filter((t) => !vids.includes(t.el?.deref()));
      const sig = (i) => i.key + i.state + (i.size || '') + (i.duration || '');
      if (!this.top) this.top = h('div', { className: 'top' }, h('b', {}), h('button', { title: L('Kapat', 'Close'), ariaLabel: L('Kapat', 'Close'), onclick: () => { this.dockOpen = this.panelFor = null; this.highlight(null); this.render(); } }, '✕'));
      this.top.firstChild.textContent = vids.length ? L(`${vids.length} video`, `${vids.length} ${vids.length === 1 ? 'video' : 'videos'}`) : L('Video Yakalayıcı', 'Video Downloader');
      const cards = vids.map((v) => this.card(v));
      const nodes = [this.top, ...loose.map((t) => this.taskView(t)), ...cards];
      this.restEl ||= h('div', {});
      this.fill(this.restEl, rest.map(sig).join() + vids.length, () => [
        vids.length || rest.length ? null : this.note(L('Henüz video bulunamadı. Videoyu oynatınca burada görünür.', 'No videos found yet. Play one and it will appear here.')),
        rest.length && this.note(vids.length ? L('Bir videoyla eşleşmeyen bağlantılar', 'Links not matched to a video') : L('Bulunan bağlantılar', 'Links found')),
        ...rest.map((i) => this.linkRow(i)),
      ]);
      nodes.push(this.restEl);
      const m = this.dockMenu;
      m._sig = null;
      if (m.childNodes.length !== nodes.length || nodes.some((n, i) => m.childNodes[i] !== n)) m.replaceChildren(...nodes);
    },
    linkRow(i) {
      const kind = i.type === 'direct' ? extOf(i.url).toUpperCase() : i.type.toUpperCase();
      const row = this.row(i.url ? fileOf(i.url) : L('Bellekteki video', 'Video in memory'), i.state === 'err' ? L('açılamadı', 'couldn’t open') : [i.frame, kind, i.duration ? fmtTime(i.duration) : fmtSize(i.size)].filter(Boolean).join(' · '), this.pick(() => download(i, settings.askWhere, null)), i.url);
      // Gömülü oynatıcıdaki video: üstüne gelince iframe çerçevelenir.
      const frame = i.win && [...document.querySelectorAll('iframe')].find((f) => f.contentWindow === i.win);
      if (frame) { row.onpointerenter = () => this.highlight(frame); row.onpointerleave = () => this.highlight(null); }
      return row;
    },
    card(v) {
      let c = this.cards.get(v);
      if (!c) {
        const thumb = h('button', { className: 'th', title: L('Sayfada göster', 'Show on page'), ariaLabel: L('Sayfada göster', 'Show on page'), onclick: () => this.show(v) });
        const go = h('button', { className: 'go', onclick: () => { const t = this.taskOf(v); if (t && !t.live && t.active) this.expand(v); else this.pinClick(v); } });
        const more = h('button', { className: 'more', title: L('Kalite ve seçenekler', 'Quality and options'), ariaLabel: L('Kalite ve seçenekler', 'Quality and options'), ariaExpanded: 'false', onclick: () => this.expand(v) }, icon('chev'));
        const text = h('div', {}, h('div', { className: 'name' }), h('div', { className: 'meta' })), sub = h('div', { className: 'sub', hidden: true });
        c = h('div', { className: 'card', onpointerenter: () => this.highlight(v), onpointerleave: () => this.highlight(null) }, thumb, text, h('div', { className: 'cap' }, go, more), sub);
        Object.assign(c, { thumb, go, more, sub });
        this.cards.set(v, c);
      }
      this.paintThumb(c.thumb, v);
      this.paintGo(c, v, 'card');
      c.classList.toggle('cur', this.hoverEl === v);
      const t = this.taskOf(v), it = itemOf(v);
      const set = (q, x) => { const e = c.querySelector(q); if (e.textContent !== x) e.textContent = x; };
      set('.name', v.getAttribute('aria-label') || v.title || (it?.page === '' ? it.title : '') || document.title || 'Video');
      set('.meta', t?.active ? [t.total && !t.live ? L(`%${Math.floor((t.done / t.total) * 100)}`, `${Math.floor((t.done / t.total) * 100)}%`) : '', t.status === 'pause' ? L('Duraklatıldı', 'Paused') : t.speed ? L(`${fmtSize(t.speed)}/sn`, `${fmtSize(t.speed)}/s`) : L('Hazırlanıyor…', 'Preparing…')].filter(Boolean).join(' · ')
        : [v.videoHeight ? `${v.videoHeight}p` : '', it ? (it.type === 'direct' ? extOf(it.url).toUpperCase() : it.type.toUpperCase()) : '', fmtSize(it?.size)].filter(Boolean).join(' · '));
      const open = this.panelFor === v;
      c.sub.hidden = !open;
      c.more.ariaExpanded = String(open);
      if (open) this.paintMenu(c.sub, v);
      return c;
    },
    expand(v) { this.panelFor = this.panelFor === v ? null : v; this.menuFor = null; this.view = 'main'; this.render(); },
    /** Videonun o anki karesi. Tuval okunmadığı, yalnızca gösterildiği için başka kökenli videolarda da çalışır. */
    paintThumb(b, v) {
      const ready = v.readyState >= 2 && v.videoWidth > 0;
      const kind = ready ? 'canvas' : v.poster ? 'img' : 'none';
      if (b._kind !== kind) {
        b._kind = kind;
        b.pic = ready ? h('canvas', {}) : v.poster ? h('img', { src: v.poster, alt: '' }) : icon('play');
        b.replaceChildren(b.pic, h('i', {}));
      }
      if (ready) {
        const r = visibleRect(v), now = Date.now();
        if (!b._at || now - b._at > (r.w > 0 && r.h > 0 ? 900 : 3000)) {
          b._at = now;
          const H = Math.round((192 * v.videoHeight) / v.videoWidth);
          if (b.pic.width !== 192 || b.pic.height !== H) { b.pic.width = 192; b.pic.height = H; }
          try { b.pic.getContext('2d').drawImage(v, 0, 0, 192, H); } catch { /* kare hazır değil */ }
        }
      }
      const d = isFinite(v.duration) ? fmtTime(v.duration) : v.duration ? L('canlı', 'live') : '';
      b.lastChild.hidden = !d;
      if (b.lastChild.textContent !== d) b.lastChild.textContent = d;
    },
    render() { if (!this.ready) return; this.paintDock(); this.track(); },

    // ── Videonun üstündeki düğme ──
    /**
     * Düğme sayfanın kökünde durduğundan, fare videodan düğmeye geçince sayfa videodan çıkıldığını sanır;
     * YouTube gibi üzerine gelince oynatan siteler önizlemeyi kapatır ve düğme tıklanamadan kaybolur.
     * Çıkış olayları fare düğmedeyken bekletilir, düğmeden ayrılınca sayfaya iletilir.
     */
    keepHover() {
      let held = [];
      const release = (to) => {
        const list = held;
        held = [];
        for (const [t, e] of list) if (!to || !t.contains(to)) t.dispatchEvent(new e.constructor(e.type, { bubbles: e.bubbles, cancelable: e.cancelable, composed: e.composed, view: W, clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY, relatedTarget: to, pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: e.isPrimary }));
      };
      for (const n of ['pointerout', 'pointerleave', 'mouseout', 'mouseleave']) W.addEventListener(n, (e) => {
        if (!this.ready || !e.isTrusted) return;
        if (e.target === this.host) { if (!e.relatedTarget) release(null); return; } // fare pencereden çıktı
        if (e.relatedTarget !== this.host || !this.root.elementFromPoint(e.clientX, e.clientY)?.closest('.pin')) return;
        held.push([e.target, e]);
        e.stopImmediatePropagation();
      }, true);
      for (const n of ['pointerover', 'mouseover']) W.addEventListener(n, (e) => { if (held.length && e.isTrusted && e.target !== this.host) release(e.target); }, true);
    },
    hover(e) {
      if (!this.ready) return;
      clearTimeout(this.ovTimer);
      if (e.target === this.host) return; // düğme veya menü üstünde: açık kalsın
      this.ovTimer = setTimeout(() => { this.hoverEl = null; this.track(); }, 3000);
      const hit = media().filter((x) => { if (x.localName !== 'video') return false; const r = x.getBoundingClientRect(); return r.width > 140 && r.height > 78 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom && coverBottom(x, e.clientX, e.clientY, this.host) === null; });
      this.hoverEl = hit.find((x) => !x.paused) || hit[0] || null; // üst üste videolarda oynayan önceliklidir
      this.track();
    },
    taskOf: (v) => tasks.find((t) => t.el?.deref() === v && (t.active || (t.status !== 'cancel' && Date.now() - t.endedAt < 4000))),
    makePin(v) {
      const go = h('button', { className: 'go', onclick: (e) => { e.stopPropagation(); this.pinClick(v); } });
      const more = h('button', { className: 'more', title: L('Kalite ve seçenekler', 'Quality and options'), ariaLabel: L('Kalite ve seçenekler', 'Quality and options'), ariaExpanded: 'false', onclick: (e) => { e.stopPropagation(); this.toggleMenu(v); } }, icon('chev'));
      const p = h('div', { className: 'pin' }, h('div', { className: 'cap glass' }, go, more), h('div', { className: 'menu glass', hidden: true }));
      p.go = go; p.more = more; p.menu = p.lastChild;
      this.wrap.append(p);
      return p;
    },
    resolveNew() { [...items.values()].filter((i) => !i.maybe && i.state === 'new').slice(0, 20).forEach(resolveItem); },
    toggleMenu(v) {
      this.menuFor = this.menuFor === v ? null : v;
      this.dockOpen = this.dockOpen === 'tasks' ? null : this.dockOpen;
      this.panelFor = null;
      this.view = 'main';
      if (this.menuFor) { scanDom(); this.resolveNew(); }
      this.render();
    },
    /** Görünen düğmeleri her karede videoya sabitler. */
    track() {
      if (!this.ready || this.raf) return;
      const step = () => {
        this.raf = 0;
        const want = new Set([this.hoverEl, this.menuFor, ...this.waiting].filter(Boolean));
        for (const t of tasks) { const v = t.el?.deref(); if (v && v.localName === 'video' && this.taskOf(v)) want.add(v); }
        for (const v of want) if (!v.isConnected) want.delete(v);
        if (this.menuFor && !want.has(this.menuFor)) this.menuFor = null;
        for (const [v, b] of this.pins) if (!want.has(v)) { b.remove(); this.pins.delete(v); }
        const zoom = frameZoom();
        this.wrap.style.setProperty('--k', Math.max(1, Math.min(zoom, innerWidth / 350, innerHeight / 450)));
        for (const v of want) {
          let b = this.pins.get(v);
          if (!b) this.pins.set(v, (b = this.makePin(v)));
          this.paintGo(b, v, 'pin');
          const r = visibleRect(v);
          const k = Math.max(1, Math.min(zoom, r.w / 82, r.h / 56)); // videoya sığacak kadar
          b.style.transform = k === 1 ? '' : `scale(${k})`;
          // Başlık çubuğu veya pencere altında kalan kısma düğme koyma: altına in, yer yoksa gizlen.
          for (let i = 0; i < 4 && r.w >= 60 && r.h >= 40; i++) {
            const c = coverBottom(v, r.left + r.w / 2, r.top + 28 * k, this.host);
            if (c === null) break;
            const d = Math.max(1, c - r.top);
            r.top += d; r.h -= d;
            if (i === 3) r.h = 0;
          }
          b.hidden = !!document.fullscreenElement || r.w < 60 || r.h < 40;
          if (b.hidden) continue;
          const open = this.menuFor === v;
          b.menu.hidden = !open;
          b.more.ariaExpanded = String(open);
          b.classList.toggle('open', open);
          // Üst-orta: köşelerde oynatıcıların kendi düğmeleri (ses, altyazı, kapat) bulunur.
          const mid = r.left + r.w / 2, x = mid - b.offsetWidth * k / 2;
          placeAt(b, x, r.top + 10 * k);
          if (open) {
            this.paintMenu(b.menu, v);
            const below = innerHeight / k - r.top / k - 62, above = r.top / k, up = below < 170 && above > below;
            b.menu.className = `menu glass${up ? ' up' : ''}`;
            b.menu.style.maxHeight = `${Math.min(320, up ? above : below)}px`;
            const w = b.menu.offsetWidth * k; // düğmenin altında ortalı, ekranın dışına taşmadan
            b.menu.style.left = `${(Math.max(6, Math.min(document.documentElement.clientWidth - w - 6, mid - w / 2)) - x) / k}px`;
          }
        }
        this.mark.hidden = !this.markEl?.isConnected;
        if (!this.mark.hidden) { const m = this.markEl.getBoundingClientRect(); this.mark.style.width = `${m.width}px`; this.mark.style.height = `${m.height}px`; placeAt(this.mark, m.left, m.top); }
        if (this.pins.size || this.markEl) this.raf = requestAnimationFrame(step);
      };
      this.raf = requestAnimationFrame(step);
    },
    /** Düğmenin durumunu çizer; aynı işlev panel kartında da kullanılır. */
    paintGo(b, v, base) {
      const t = this.taskOf(v);
      const st = !t ? (this.waiting.has(v) ? 'wait' : 'idle') : t.status === 'run' ? (t.live ? 'live' : 'run') : t.status;
      if (b._st !== st) {
        b._st = st;
        const [cls, ic, tip] = {
          idle: ['idle', 'down', L('Videoyu indir', 'Download video')], wait: ['busy spin', 'down', L('Hazırlanıyor', 'Preparing')], run: ['busy', 'down', L('İniyor — ayrıntı için tıkla', 'Downloading. Click for details')],
          live: ['busy spin', 'stop', L('Kaydediliyor — bitirmek için tıkla', 'Recording. Click to finish')], pause: ['bad', 'bad', L('Duraklatıldı — ayrıntı için tıkla', 'Paused. Click for details')], done: ['ok', 'ok', L('İndirildi', 'Downloaded')], err: ['bad', 'bad', L('İndirilemedi — ayrıntı için tıkla', 'Download failed. Click for details')],
        }[st];
        b.className = `${base} ${cls}`;
        b.go.title = b.go.ariaLabel = tip;
        b.go.replaceChildren(icon(ic), ...(cls.startsWith('busy') ? [ring()] : []));
        if (st === 'wait' || st === 'live') setRing(b.go, 0.25);
      }
      if (st === 'run') setRing(b.go, t.total ? t.done / t.total : 0);
    },
    async pinClick(v) {
      if (this.waiting.has(v)) return;
      const t = this.taskOf(v);
      if (t?.active && t.live) { t.finishEarly(); return; }
      if (t?.status === 'done') return; // çift tıklamada ikinci kopyayı indirme
      if (t) { if (this.dockOpen === 'panel') this.expand(v); else this.toggleMenu(v); return; }
      this.menuFor = this.panelFor = null;
      this.waiting.add(v);
      this.track();
      const before = tasks[0];
      const run = quickDownload(v);
      // Görev açılınca bekleme halkasını ilerleme halkasına bırak.
      while (tasks[0] === before && await Promise.race([run.then(() => false, () => false), sleep(100).then(() => true)]));
      this.waiting.delete(v);
      const end = await run;
      if (end?.status === 'err') this.toast(end.note);
    },
  };

  // ───────────────────────────── Başlat ─────────────────────────────
  if (settings.mse) hookMse();
  hookNetwork();
  // DRM kullanan oynatıcıyı işaretle; bu akışlar bilerek indirilmez.
  document.addEventListener('encrypted', (e) => { for (const c of mseList) if (c.video() === e.target) { c.drm = true; ui.changed(); } }, true);
  for (const ev of ['loadedmetadata', 'play']) document.addEventListener(ev, scheduleScan, true);
  wrap(W.HTMLMediaElement.prototype, 'play', (f, self, args) => { if (!self.isConnected && self.localName === 'video') { extraMedia.add(self); scheduleScan(); } return Reflect.apply(f, self, args); });
  new MutationObserver(scheduleScan).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  ui.keepHover();
  let moved = 0;
  document.addEventListener('pointermove', (e) => { const t = Date.now(); if (t - moved > 120) { moved = t; ui.hover(e); } }, { capture: true, passive: true });
  W.addEventListener('beforeunload', (e) => { if (tasks.some((t) => t.active)) e.preventDefault(); });
  const boot = () => { ui.init(); scheduleScan(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();
  /*@@TEST@@*/
})();
