import { L, W } from './core/env.js';
import { media } from './core/media-elements.js';
import { BlobSink, extOfMime, mimeOf, rawWarning } from './core/sinks.js';
import { AbortedError, DrmError, fmtTime, nextId, sleep, wrap } from './core/util.js';
import { view } from './core/view.js';
import { makeDemuxer, sniff } from './media/index.js';
import { Mp4Writer } from './media/mp4-writer.js';
import { settings } from './settings.js';

// MSE: oynatıcının tarayıcıya verdiği ses/görüntü baytlarını kopyalar.
/** @type {Capture[]} */
export const mseList = [];
class Capture {
  type = 'mse';
  key = `mse:${nextId()}`;
  buffers = [];
  bytes = 0;
  urls = new Set();
  /** Bellek sınırı doldu, yeni veri alınmıyor */
  full = false;
  drm = false;
  /** İndirme sürüyor, bellekten atılamaz */
  busy = false;
  dead = false;
  /** Kaynağın kapandığı ilk fark edilen an */
  goneAt = 0;
  at = Date.now();
  constructor(ms) {
    this.ms = new WeakRef(ms);
  }
  get mimes() {
    return this.buffers.map((b) => b.mime);
  }
  video() {
    for (const v of media())
      if (this.urls.has(v.currentSrc) || this.urls.has(v.src) || (v.srcObject && v.srcObject === this.ms.deref())) return v;
    return null;
  }
  /** Tüm izlerde yakalanmış ortak aralıklar */
  covered() {
    const act = this.buffers.filter((b) => b.log.length);
    if (!act.length) return [];
    return act
      .map((b) => b.ranges)
      .reduce((A, B) => {
        const r = [];
        for (const [a, b] of A) for (const [c, d] of B) if (Math.min(b, d) > Math.max(a, c)) r.push([Math.max(a, c), Math.min(b, d)]);
        return r;
      });
  }
  seconds() {
    return this.covered().reduce((s, [a, b]) => s + b - a, 0);
  }
}
const addRange = (rs, a, b) => {
  const out = [];
  for (const r of rs) {
    if (r[1] < a - 0.15 || r[0] > b + 0.15) out.push(r);
    else {
      a = Math.min(a, r[0]);
      b = Math.max(b, r[1]);
    }
  }
  out.push([a, b]);
  return out.sort((x, y) => x[0] - y[0]);
};
function drop(c) {
  mseList.splice(mseList.indexOf(c), 1);
  c.buffers.forEach((b) => {
    b.log = [];
  });
  c.dead = true;
}
function trimCaptures(cur) {
  const limit = settings.mseLimitMB * 2 ** 20;
  let sum = mseList.reduce((s, c) => s + c.bytes, 0);
  for (const c of [...mseList]) {
    if (sum <= limit) return;
    if (c === cur || c.busy) continue;
    sum -= c.bytes;
    drop(c);
  }
  if (sum > limit) cur.full = true;
}

export const blobUrls = new Map(); // adres → { blob, revoked }
const GONE_MS = 60000;
/**
 * Sayfanın bıraktığı videoların kopyalarını bellekten atar. Kaynağı toplanmış ya da bir
 * dakikadır kapalı olan yakalama ile geri çekilmiş ve oynatılmayan Blob'lar silinir.
 */
export function releaseMemory(elements, now = Date.now()) {
  for (const c of [...mseList]) {
    const ms = c.ms.deref();
    if (!ms && !c.busy) {
      drop(c);
      continue;
    }
    if (c.busy || !c.bytes || ms.readyState !== 'closed') {
      c.goneAt = 0;
      continue;
    }
    c.goneAt ||= now;
    if (now - c.goneAt >= GONE_MS) drop(c);
  }
  const used = new Set(elements.flatMap((v) => [v.currentSrc, v.src]));
  for (const [url, b] of blobUrls)
    if (b.revoked && !used.has(url)) {
      blobUrls.delete(url);
      view.forget(url);
    }
}

export function hookMse() {
  const sbMap = new WeakMap(),
    msMap = new WeakMap();
  const capOf = (ms) => {
    let c = msMap.get(ms);
    if (!c) {
      msMap.set(ms, (c = new Capture(ms)));
      mseList.push(c);
    }
    return c;
  };
  for (const MS of new Set([W.MediaSource, W.ManagedMediaSource].filter(Boolean))) {
    wrap(MS.prototype, 'addSourceBuffer', (f, self, args) => {
      const sb = Reflect.apply(f, self, args);
      try {
        const cap = capOf(self),
          rec = { cap, mime: String(args[0]), log: [], ranges: [], kept: false };
        cap.buffers.push(rec);
        sbMap.set(sb, rec);
        sb.addEventListener('updateend', () => {
          if (!rec.kept) return; // bellek dolunca saklanmayan veri yakalanmış sayılmasın
          try {
            for (let i = 0; i < sb.buffered.length; i++) rec.ranges = addRange(rec.ranges, sb.buffered.start(i), sb.buffered.end(i));
          } catch {
            /* kaldırılmış tampon */
          }
        });
        view.changed();
      } catch {
        /* sayfanın akışını bozma */
      }
      return sb;
    });
  }
  const SB = W.SourceBuffer?.prototype;
  wrap(SB, 'appendBuffer', (f, self, args) => {
    const out = Reflect.apply(f, self, args);
    try {
      const rec = sbMap.get(self);
      if (rec) rec.kept = !rec.cap.full && !rec.cap.dead && !rec.cap.drm;
      if (rec?.kept) {
        const blob = new Blob([args[0]]);
        const first = !rec.cap.bytes;
        rec.log.push({ n: nextId(), blob, off: self.mode === 'sequence' ? 0 : self.timestampOffset, mime: rec.mime });
        rec.cap.bytes += blob.size;
        trimCaptures(rec.cap);
        if (first) view.changed();
      }
    } catch {
      /* sayfanın akışını bozma */
    }
    return out;
  });
  wrap(SB, 'abort', (f, self, args) => {
    const rec = sbMap.get(self);
    if (rec?.log.length && !rec.log.at(-1).abort) rec.log.push({ n: nextId(), abort: true });
    return Reflect.apply(f, self, args);
  });
  wrap(SB, 'changeType', (f, self, args) => {
    const o = Reflect.apply(f, self, args);
    const r = sbMap.get(self);
    if (r) r.mime = String(args[0]);
    return o;
  });
  wrap(W.URL, 'createObjectURL', (f, self, args) => {
    const url = Reflect.apply(f, self, args);
    try {
      const o = args[0];
      if (o && (o instanceof (W.MediaSource || Blob) || (W.ManagedMediaSource && o instanceof W.ManagedMediaSource)))
        capOf(o).urls.add(url);
      else if (o instanceof W.Blob && /^(video|audio)\//.test(o.type)) blobUrls.set(url, { blob: o, revoked: false });
    } catch {
      /* yoksay */
    }
    return url;
  });
  wrap(W.URL, 'revokeObjectURL', (f, self, args) => {
    const b = blobUrls.get(args[0]);
    if (b) b.revoked = true;
    return Reflect.apply(f, self, args);
  });
}

const typeOfMime = (mime, data) =>
  /webm|matroska/.test(mime)
    ? 'webm'
    : /mp4/.test(mime)
      ? 'mp4'
      : /mp2t/.test(mime)
        ? 'ts'
        : /aac/.test(mime)
          ? 'aac'
          : /^audio\/mpeg/.test(mime)
            ? 'mp3'
            : sniff(data);
/** İlk örnek çıkana dek dener: bu iz MP4'e çevrilebiliyor mu? */
async function convertible(rec) {
  let dem = null;
  for (const e of rec.log) {
    if (e.abort) continue;
    const data = new Uint8Array(await e.blob.arrayBuffer());
    dem ||= makeDemuxer(typeOfMime(e.mime, data));
    if (!dem) return false;
    try {
      const got = dem.push(data);
      if (dem.unsupported?.size) return false;
      if (got.length) return true;
    } catch (err) {
      if (err instanceof DrmError) throw err;
      return false;
    }
  }
  return true;
}
/** Yakalanan izleri oynatıcıya verildiği biçimde, her birini ayrı dosyaya yazar. */
async function saveRaw(task, recs, sink, name) {
  task.total = recs.reduce((n, r) => n + r.log.length, 0);
  task.warn = rawWarning(recs.length);
  for (const [i, r] of recs.entries()) {
    const out = i ? new BlobSink() : sink;
    for (const e of [...r.log]) {
      await task.gate();
      task.done++;
      if (!e.abort) await out.write(new Uint8Array(await e.blob.arrayBuffer()));
    }
    const file = name.replace(/\.[^.]+$/, `${i ? `.${i + 1}` : ''}.${extOfMime(r.mime) || 'mp4'}`);
    await out.close(file, mimeOf(file.split('.').pop()));
  }
}

export async function downloadCapture(task, cap, sink, name) {
  cap.busy = true;
  try {
    const recs = cap.buffers.filter((b) => b.log.length);
    if (!recs.length) throw new Error(L('Henüz yakalanmış veri yok', 'Nothing has been captured yet'));
    for (const r of recs)
      if (!(await convertible(r))) {
        await saveRaw(task, recs, sink, name);
        return;
      }
    const all = recs.flatMap((r, i) => r.log.map((e) => ({ r, e, i }))).sort((a, b) => a.e.n - b.e.n);
    const w = new Mp4Writer(sink);
    await w.begin();
    task.total = all.length;
    const state = new Map();
    for (const { r, e, i } of all) {
      await task.gate();
      let s = state.get(r);
      task.done++;
      if (e.abort) {
        s?.dem.reset();
        continue;
      }
      const data = new Uint8Array(await e.blob.arrayBuffer());
      if (!s || s.mime !== e.mime) {
        const type = typeOfMime(e.mime, data);
        const dem = makeDemuxer(type);
        if (!dem) throw new Error(L(`Desteklenmeyen akış türü: ${e.mime}`, `Unsupported stream type: ${e.mime}`));
        state.set(r, (s = { dem, mime: e.mime }));
      }
      for (const b of s.dem.push(data)) await w.addBatch(i, b, e.off || 0);
    }
    for (const [r, s] of state) for (const b of s.dem.flush()) await w.addBatch(recs.indexOf(r), b, r.log.at(-1).off || 0);
    const { tracks, duration } = await w.finish();
    if (tracks.some((t) => t.entries.length > 1))
      task.warn = L(
        'Yakalama sırasında kalite değişmiş; bazı oynatıcılarda sorun olursa kaliteyi sabitleyip yeniden dene.',
        'The quality changed during capture. If the file doesn’t play well, lock the quality in the player and try again.',
      );
    task.note = fmtTime(duration);
    await sink.close(name, mimeOf(name.split('.').pop()));
  } catch (e) {
    if (e instanceof DrmError) cap.drm = true;
    throw e;
  } finally {
    cap.busy = false;
  }
}

/** Videoyu tampon ucuna atlata atlata sonuna kadar yükletir. */
export async function walkCapture(task, cap) {
  const v = cap.video();
  if (!v) throw new Error(L('Bu akışa bağlı video öğesi bulunamadı', 'Couldn’t find the video for this stream'));
  if (!isFinite(v.duration))
    throw new Error(
      L('Canlı yayında menüdeki “Yakalanan kısmı indir” seçeneğini kullan', 'For live video, use “Download captured part” in the menu'),
    );
  const was = { t: v.currentTime, muted: v.muted, paused: v.paused };
  v.muted = true;
  cap.busy = true;
  let last = -1,
    stall = Date.now();
  try {
    while (!task.stopped) {
      await task.gate();
      if (cap.full) {
        task.warn = L(
          'Yakalama bellek sınırına ulaştı; dosya eksik olabilir. Sınırı ayarlardan artırabilirsin.',
          'Capture reached its memory limit, so the file may be incomplete. You can raise the limit in Settings.',
        );
        break;
      }
      const rs = cap.covered(),
        dur = v.duration;
      const head = rs.find((r) => r[0] <= 0.6);
      const end = head ? head[1] : 0;
      task.done = Math.floor(end);
      task.total = Math.ceil(dur);
      task.note = L(`Yükleniyor: ${fmtTime(end)} / ${fmtTime(dur)}`, `Loading: ${fmtTime(end)} / ${fmtTime(dur)}`);
      if (end >= dur - 0.6) break;
      const have = cap.seconds();
      if (have > last + 0.05) {
        last = have;
        stall = Date.now();
      }
      const idle = Date.now() - stall;
      if (idle > 45000) {
        task.warn = L(
          'Video sonuna kadar yüklenemedi; yalnızca yakalanan bölüm kaydedildi. Sayfayı yenileyip yeniden deneyebilirsin.',
          'The video didn’t load to the end, so only the captured part was saved. Reload the page to try again.',
        );
        break;
      }
      const target = Math.max(0, end - 0.5);
      if (Math.abs(v.currentTime - target) > 2.5 || idle > 6000) {
        v.currentTime = target;
        if (idle > 6000) await sleep(1500);
      }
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
export async function recordElement(task, v, sink, name, mime) {
  const own = v.srcObject instanceof W.MediaStream;
  const stream = own ? v.srcObject : (v.captureStream || v.mozCaptureStream).call(v);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8e6 });
  let chain = Promise.resolve();
  rec.ondataavailable = (e) => {
    chain = chain.then(async () => {
      const d = new Uint8Array(await e.data.arrayBuffer());
      if (d.length) {
        task.addBytes(d.length);
        await sink.write(d);
      }
    });
  };
  const ended = new Promise((r) => {
    rec.onstop = r;
  });
  task.live = true;
  rec.start(1000);
  v.addEventListener('ended', () => task.finishEarly(), { once: true });
  await Promise.race([task.stopP, ended]);
  if (rec.state !== 'inactive') rec.stop();
  await ended;
  if (!own) stream.getTracks().forEach((t) => t.stop());
  await chain;
  if (task.signal.aborted) throw new AbortedError();
  await sink.close(name, mimeOf(name.split('.').pop()));
}
