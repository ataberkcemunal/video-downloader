import { rd32, tag4 } from './core/bytes.js';
import { L, W } from './core/env.js';
import { watchIdle } from './core/idle.js';
import { armRescue } from './core/rescue.js';
import { media } from './core/media-elements.js';
import { BlobSink, extOfMime, mimeOf, rawWarning } from './core/sinks.js';
import { steadySleep } from './core/timer.js';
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
          rec = { cap, mime: String(args[0]), log: [], ranges: [], kept: false, since: 0 };
        cap.buffers.push(rec);
        sbMap.set(sb, rec);
        sb.addEventListener('updateend', () => {
          if (!rec.kept) return; // bellek dolunca saklanmayan veri yakalanmış sayılmasın
          try {
            for (let i = 0; i < sb.buffered.length; i++) {
              const a = Math.max(rec.since, sb.buffered.start(i)),
                b = sb.buffered.end(i);
              if (b > a) rec.ranges = addRange(rec.ranges, a, b);
            }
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
const isInit = (d) => /^(ftyp|moov)$/.test(tag4(d, 4)) || rd32(d, 0) === 0x1a45dfa3;
/** Dosyaya yazılan veriyi bellekten düşürür; sonraki kayıtlar açılabilsin diye son başlık parçası kalır. */
function release(cap, rec, e, data) {
  const drops = isInit(data) ? rec.log.filter((x) => x.init) : [e];
  if (isInit(data)) e.init = true;
  rec.log = rec.log.filter((x) => !drops.includes(x));
  for (const x of drops) cap.bytes -= x.blob?.size || 0;
  if (cap.full && cap.bytes < (settings.mseLimitMB * 2 ** 20) / 2) cap.full = false;
}

/**
 * Yakalanan veriyi dosyaya yazar. `live` ise durmaz: oynatıcıya yeni gelen veriyi, kullanıcı bitirene
 * ya da yayın kapanana dek ekler. MP4'e çevrilemeyen izler özgün biçimiyle ayrı dosyalara yazılır.
 */
export async function downloadCapture(task, cap, sink, name, live = false) {
  cap.busy = true;
  task.live = live;
  const state = new Map(),
    outs = new Map();
  let w = null,
    raw = false,
    last = 0,
    wrote = false;
  const consume = async (r, e) => {
    if (e.abort) {
      state.get(r)?.dem.reset();
      return;
    }
    const data = new Uint8Array(await e.blob.arrayBuffer());
    if (raw) {
      if (!outs.has(r)) outs.set(r, outs.size ? new BlobSink() : sink);
      await outs.get(r).write(data);
    } else {
      let s = state.get(r);
      if (!s || s.mime !== e.mime) {
        const dem = makeDemuxer(typeOfMime(e.mime, data));
        if (!dem) throw new Error(L(`Desteklenmeyen akış türü: ${e.mime}`, `Unsupported stream type: ${e.mime}`));
        state.set(r, (s = { dem, mime: e.mime }));
      }
      s.off = e.off || 0;
      for (const b of s.dem.push(data)) {
        await w.addBatch(cap.buffers.indexOf(r), b, s.off);
        wrote = true;
      }
    }
    if (live) {
      task.addBytes(data.length);
      release(cap, r, e, data);
    }
  };
  try {
    const recs = cap.buffers.filter((b) => b.log.length);
    if (!recs.length) throw new Error(L('Henüz yakalanmış veri yok', 'Nothing has been captured yet'));
    for (const r of recs) if (!(await convertible(r))) raw = true;
    if (!raw) {
      w = new Mp4Writer(sink);
      await w.begin();
    }
    const rawFiles = () =>
      [...outs].map(([r, out], i) => ({ out, file: name.replace(/\.[^.]+$/, `${i ? `.${i + 1}` : ''}.${extOfMime(r.mime) || 'mp4'}`) }));
    if (live)
      armRescue(task, sink, () => {
        if (raw) for (const { out, file } of rawFiles()) out.saveCopy(file);
        else if (wrote) sink.saveCopy(name, w.build());
      });
    const gap = L(
      'Yakalama belleği dolduğu için kaydın bir bölümü eksik olabilir.',
      'Part of the recording may be missing because the capture memory was full.',
    );
    let idle = false;
    if (live)
      watchIdle(
        task,
        () => last,
        () => {
          idle = true;
        },
        cap.video(),
      );
    try {
      for (;;) {
        const closed = idle || cap.dead || cap.ms.deref()?.readyState !== 'open';
        const next = cap.buffers.flatMap((r) => r.log.filter((e) => e.n > last).map((e) => ({ r, e }))).sort((a, b) => a.e.n - b.e.n);
        if (!live) task.total = next.length;
        else if (cap.full) task.warn = gap;
        for (const { r, e } of next) {
          await task.gate();
          last = e.n;
          await consume(r, e);
          task.done++;
        }
        if (live && closed && !task.stopped) task.cut = true;
        if (!live || task.stopped || closed) break;
        await Promise.race([steadySleep(500), task.stopP]);
        await task.gate();
      }
    } catch (e) {
      // Uzun kayıt tek bozuk parça yüzünden kaybolmasın.
      if (!live || !wrote || e instanceof AbortedError || e instanceof DrmError) throw e;
      task.warn = L(
        `Kayıt yarıda kesildi (${e.message}); o ana kadarki bölüm kaydedildi.`,
        `Recording was cut off (${e.message}). The part recorded so far was saved.`,
      );
    }
    task.rescue = null;
    if (live) task.note = L('Dosya hazırlanıyor…', 'Preparing the file…');
    if (raw) {
      task.note = '';
      task.warn ||= rawWarning(outs.size);
      for (const { out, file } of rawFiles()) await out.close(file, mimeOf(file.split('.').pop()));
      return;
    }
    for (const [r, s] of state) for (const b of s.dem.flush()) await w.addBatch(cap.buffers.indexOf(r), b, s.off);
    const { tracks, duration } = await w.finish();
    if (tracks.some((t) => t.entries.length > 1))
      task.warn ||= L(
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
    // Kaydedilip bellekten düşen bölüm "yakalanan" süreye yeniden sayılmasın.
    if (live)
      for (const r of cap.buffers) {
        r.since = Math.max(0, ...r.ranges.map((x) => x[1]));
        r.ranges = [];
      }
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
  armRescue(task, sink, () => sink.saveCopy(name));
  rec.start(1000);
  const cut = () => {
    if (task.stopped) return;
    task.cut = true;
    task.finishEarly();
  };
  for (const ev of ['ended', 'emptied']) v.addEventListener(ev, cut, { once: true });
  ended.then(cut);
  watchIdle(task, () => v.currentTime, cut, v);
  await Promise.race([task.stopP, ended]);
  for (const ev of ['ended', 'emptied']) v.removeEventListener(ev, cut);
  if (rec.state !== 'inactive') rec.stop();
  await ended;
  if (!own) stream.getTracks().forEach((t) => t.stop());
  await chain;
  task.rescue = null;
  if (task.signal.aborted) throw new AbortedError();
  await sink.close(name, mimeOf(name.split('.').pop()));
}
