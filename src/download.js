import { cat, u64, zeros } from './core/bytes.js';
import { L, aes } from './core/env.js';
import { watchIdle } from './core/idle.js';
import { armRescue } from './core/rescue.js';
import { firmProbe, getText, request, retrying } from './core/net.js';
import { BlobSink, cutWarning, extOfMime, mimeOf, rawWarning } from './core/sinks.js';
import { pool } from './core/tasks.js';
import { steadySleep } from './core/timer.js';
import { AbortedError, DrmError, fmtTime } from './core/util.js';
import { parseM3U8 } from './manifest/m3u8.js';
import { makeDemuxer, sniff } from './media/index.js';
import { Mp4Demuxer } from './media/mp4-demuxer.js';
import { Mp4Writer } from './media/mp4-writer.js';
import { tsStart } from './media/ts.js';
import { settings } from './settings.js';

// ── Segment indirme (HLS + DASH) ──
export async function decrypt(task, data, key, seq, referer) {
  if (!aes)
    throw new Error(L('Şifreli akış yalnızca HTTPS sayfalarda çözülebilir', 'Encrypted streams can only be decoded on HTTPS pages'));
  const keys = (task.keys ||= new Map());
  if (!keys.has(key.url))
    keys.set(
      key.url,
      task.get(key.url, { referer }).then((raw) => aes.importKey('raw', raw, 'AES-CBC', false, ['decrypt'])),
    );
  const k = await keys.get(key.url);
  const iv = key.iv
    ? new Uint8Array(
        key.iv
          .replace(/^0x/i, '')
          .padStart(32, '0')
          .match(/../g)
          .map((x) => parseInt(x, 16)),
      )
    : new Uint8Array([...zeros(8), ...u64(seq)]);
  try {
    return new Uint8Array(await aes.decrypt({ name: 'AES-CBC', iv }, k, data));
  } catch {
    throw new Error(L('Şifreli parça çözülemedi', 'Couldn’t decrypt a segment'));
  }
}

/** Tek dosyalık DASH akışını aralıklara böler. */
async function expandWhole(task, segs, referer) {
  const out = [];
  for (const s of segs) {
    if (!s.whole) {
      out.push(s);
      continue;
    }
    const { ranged, size } = await firmProbe(s.url, referer, task.signal);
    if (!ranged) {
      out.push(s);
      continue;
    }
    const step = 4 << 20,
      n = Math.ceil(size / step);
    for (let i = 0; i < n; i++)
      out.push({ ...s, range: [i * step, Math.min(size, (i + 1) * step) - 1], time: s.time + (s.dur * i) / n, cont: i > 0, partial: true });
  }
  return out;
}

/**
 * Videonun ilk karesinin akıştaki zamanı (saniye); HLS altyazıları bu saate göre yazılır.
 * Okunamazsa 0 döner: altyazı yine de iner, yalnızca hizası yayının kendi saatine kalır.
 */
export async function probeStart(task, it, referer) {
  try {
    const list = it?.opts?.find((o) => o.url)?.url;
    if (it?.type !== 'hls' || !list) return 0;
    const seg = parseM3U8(await getText(list, { referer, signal: task.signal }), list).segs[0];
    const part = async (x) => {
      const d = (await request(x.url, { range: x.range, referer, signal: task.signal })).data;
      return x.key ? decrypt(task, d, x.key, seg.seq, referer) : d;
    };
    const [init, data] = await Promise.all([seg.map ? part(seg.map) : null, part(seg)]);
    const dem = makeDemuxer(sniff(init || data));
    const got = [...(init ? dem.push(init) : []), ...dem.push(data), ...dem.flush()];
    const starts = got.flatMap((b) => b.runs.map((r) => Math.min(...r.samples.slice(0, 32).map((s) => s.t + s.c)) / r.info.timescale));
    return starts.length ? Math.min(...starts) : 0;
  } catch (e) {
    if (e instanceof AbortedError) throw e;
    return 0;
  }
}

function keepKinds(batch, accept) {
  const runs = batch.runs.filter((r) => accept.has(r.info.kind));
  if (runs.length === batch.runs.length) return batch;
  const parts = [];
  let o = 0;
  for (const r of runs)
    r.samples = r.samples.map((s) => {
      parts.push(batch.data.subarray(s.o, s.o + s.s));
      const x = { ...s, o };
      o += s.s;
      return x;
    });
  return { data: cat(parts), runs };
}

/**
 * sources: [{ key, segs, accept:Set, live, reload }]
 * Akışları zaman sırasıyla iç içe indirir ve tek MP4'e yazar.
 * Tanınmayan kodeklerde dönüştürmeden, ham hâliyle birleştirir.
 */
export async function downloadStreams(task, sources, sink, name, referer, embed = null) {
  for (const s of sources) s.segs = await expandWhole(task, s.segs, referer);
  if (sources.some((s) => !s.segs.length)) throw new Error(L('Listede indirilecek parça yok', 'The playlist has no segments to download'));
  const maps = new Map();
  const getMap = (seg) => {
    const id = `${seg.map.url}|${seg.map.range}`;
    if (!maps.has(id))
      maps.set(
        id,
        task
          .get(seg.map.url, { range: seg.map.range, referer })
          .then((d) => (seg.map.key ? decrypt(task, d, seg.map.key, seg.seq, referer) : d)),
      );
    return maps.get(id).then((data) => ({ id, data }));
  };
  const load = ({ src, seg }) =>
    (seg.p ||= (async () => {
      const [map, raw] = await Promise.all([
        seg.map ? getMap(seg) : null,
        task.get(seg.url, { range: seg.range, referer, optional: src.live }),
      ]);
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
    if (!dem) {
      raw = true;
      continue;
    }
    try {
      const got = [...(f.map ? dem.push(f.map.data) : []), ...dem.push(f.data), ...dem.flush()];
      if (dem.unsupported?.size || (src.type === 'ts' && !got.length)) raw = true;
    } catch (e) {
      if (e instanceof DrmError) throw e;
      raw = true;
    }
  }
  task.total = sources.reduce((n, s) => n + s.segs.length, 0);
  const anyLive = sources.some((s) => s.live);
  let newest = null;
  if (anyLive) {
    task.live = true;
    watchIdle(
      task,
      () => newest,
      () => sources.forEach((s) => (s.live = false)),
    );
  }

  const merged = () => sources.flatMap((src) => src.segs.map((seg) => ({ src, seg }))).sort((a, b) => a.seg.time - b.seg.time);
  let lost = 0;
  async function* jobs() {
    yield* merged();
    for (const s of sources) s.lastSeg = s.segs[s.segs.length - 1];
    while (sources.some((s) => s.live) && !task.stopped && !task.signal.aborted) {
      await Promise.race([steadySleep(Math.max(1000, sources[0].target * 500)), task.stopP]);
      for (const s of sources) {
        s.segs = [];
        if (!s.live || task.stopped) continue;
        let pl;
        try {
          pl = parseM3U8(await getText(s.url, { referer, signal: task.signal, waits: [] }), s.url); // döngü zaten yineliyor
          lost = 0;
        } catch (e) {
          if (e instanceof AbortedError) throw e;
          // Yayın bitince liste çoğu kez silinir; sonsuza dek sorma, ineni kaydet.
          if (++lost >= 10) s.live = false;
          continue;
        }
        let prev = null;
        for (const seg of pl.segs) {
          const l = s.lastSeg,
            jump = prev ? seg.grp - prev.grp : 0;
          prev = { grp: seg.grp };
          if (seg.seq <= l.seq) continue;
          seg.grp = l.grp + jump;
          seg.time = l.time + l.dur;
          s.segs.push((s.lastSeg = newest = seg));
        }
        if (!pl.live) s.live = false;
      }
      yield* merged();
    }
    if (anyLive && !task.stopped) task.cut = true;
  }

  /** Uzun canlı kayıt tek bozuk parça yüzünden kaybolmasın: o ana kadar yazılan saklanır. */
  const run = async (consume, wrote) => {
    try {
      await pool(task, jobs(), load, consume);
    } catch (e) {
      if (!anyLive || !wrote() || e instanceof AbortedError || e instanceof DrmError) throw e;
      task.warn = cutWarning(e);
    }
  };

  if (raw) {
    const ext = { ts: 'ts', mp4: 'mp4', webm: 'webm', aac: 'aac', mp3: 'mp3' };
    const base = name.replace(/\.[^.]+$/, '');
    sources.forEach((s, i) => {
      s.sink = i ? new BlobSink() : sink;
      s.name = `${base}${i ? L('.ses', '.audio') : ''}.${ext[s.type] || 'ts'}`;
    });
    task.warn = rawWarning(sources.length);
    if (anyLive) armRescue(task, sink, () => sources.forEach((s) => s.sink.saveCopy(s.name)));
    const save = async ({ src, seg }, v) => {
      seg.p = null;
      task.done++;
      if (!v) return;
      if (v.map && v.map.id !== src.mapId) {
        src.mapId = v.map.id;
        await src.sink.write(v.map.data);
      }
      const skip = src.type === 'ts' ? Math.max(0, tsStart(v.data)) : 0;
      await src.sink.write(v.data.subarray(skip));
    };
    await run(save, () => sink.pos > 0);
    task.rescue = null;
    for (const s of sources) await s.sink.close(s.name, mimeOf(s.name.split('.').pop()));
    return;
  }

  const w = new Mp4Writer(sink);
  await w.begin();
  if (anyLive) armRescue(task, sink, () => w.tracks.size && sink.saveCopy(name, w.build()));
  let missing = 0;
  const mux = async ({ src, seg }, v) => {
    seg.p = null;
    task.done++;
    if (!v) {
      missing++;
      return;
    }
    const newGroup = seg.grp !== undefined && seg.grp !== src.grp;
    if (!src.dem || newGroup) {
      const old = src.dem;
      src.dem = makeDemuxer(v.map ? sniff(v.map.data) : sniff(v.data) || src.type);
      if (!src.dem) throw new Error(L('Akış biçimi yarıda değişti', 'The stream format changed partway through'));
      if (old instanceof Mp4Demuxer && src.dem instanceof Mp4Demuxer && v.map && v.map.id === src.mapId) src.dem.tracks = old.tracks;
      if (!(v.map && v.map.id === src.mapId && src.dem instanceof Mp4Demuxer)) src.mapId = null;
    }
    if (v.map && v.map.id !== src.mapId) {
      src.mapId = v.map.id;
      src.dem.push(v.map.data);
    }
    const got = [...src.dem.push(v.data), ...(seg.partial ? [] : src.dem.flush())];
    if (newGroup && got.length) {
      // Reklam/bölüm geçişinde zaman damgaları sıfırlanır; oynatma listesinin saatine hizala.
      const first = Math.min(...got.flatMap((b) => b.runs.map((r) => (r.samples[0].t + r.samples[0].c) / r.info.timescale)));
      if (src.origin === undefined) {
        src.origin = first - seg.time;
        src.shift = 0;
      } else src.shift = seg.time + src.origin - first;
      src.grp = seg.grp;
    }
    for (const b of got) await w.addBatch(src.key, keepKinds(b, src.accept), seg.off ?? src.shift ?? 0);
  };
  await run(mux, () => w.tracks.size > 0);
  for (const src of sources)
    if (src.dem) for (const b of src.dem.flush()) await w.addBatch(src.key, keepKinds(b, src.accept), src.shift || 0);
  if (missing)
    task.warn ||= L(
      `${missing} parça sunucuda bulunamadı; kayıtta kısa atlamalar olabilir.`,
      `${missing} ${missing === 1 ? 'segment was' : 'segments were'} missing on the server, so the file may have short gaps.`,
    );
  task.rescue = null;
  task.note = L('Dosya hazırlanıyor…', 'Preparing the file…');
  await embed?.(w);
  const { duration } = await w.finish();
  task.note = fmtTime(duration);
  await sink.close(name, mimeOf(name.split('.').pop()));
}

// ── Doğrudan dosya ──
const NOT_MEDIA = /^(text\/(html|css|javascript)|application\/(json|xml|javascript))/i;
export async function downloadDirect(task, url, sink, name, referer) {
  const { ranged, size, type } = await firmProbe(url, referer, task.signal);
  task.size = size;
  if (NOT_MEDIA.test(type)) throw new Error(L('Adres bir video dosyası değil', 'The address isn’t a video file'));
  if (ranged) {
    const step = Math.min(8 << 20, Math.max(1 << 20, Math.ceil(size / (settings.threads * 8))));
    task.total = Math.ceil(size / step);
    const gen = (function* () {
      for (let i = 0; i < task.total; i++) yield [i * step, Math.min(size, (i + 1) * step) - 1];
    })();
    await pool(
      task,
      gen,
      (range) => task.get(url, { range, referer, exact: true }),
      async (_, data) => {
        await sink.write(data);
        task.done++;
      },
    );
  } else if (size > 1.5 * 2 ** 30 && sink instanceof BlobSink) {
    task.note = L('Tarayıcının indirme yöneticisine devredildi', 'Handed over to the browser’s download manager');
    await new Promise((res, rej) => {
      const job = GM_download({
        url,
        name,
        headers: { Referer: referer },
        onload: () => res(undefined),
        onerror: (e) =>
          rej(
            new Error(
              L(
                `Tarayıcı indiremedi: ${e?.error || 'bilinmeyen hata'}`,
                `The browser couldn’t download it: ${e?.error || 'unknown error'}`,
              ),
            ),
          ),
      });
      task.signal.addEventListener('abort', () => {
        job?.abort?.();
        rej(new AbortedError());
      });
    });
    return;
  } else {
    const r = await retrying(
      () =>
        request(url, {
          referer,
          long: true,
          signal: task.signal,
          onBytes: (n) => task.addBytes(n),
          onChunk: async (c) => {
            await task.gate();
            await sink.write(c);
          },
        }),
      task.signal,
    );
    if (r.data?.length) await sink.write(r.data);
  }
  await sink.close(name, mimeOf(name.split('.').pop()));
}

/**
 * Sonu olmayan HTTP yayını: kullanıcı bitirene ya da bağlantı kopana dek kaydeder.
 * Tanınan türler MP4'e çevrilir, diğerleri geldiği gibi yazılır.
 */
export async function downloadLive(task, url, sink, name, referer, ctype) {
  task.live = true;
  const ac = new AbortController();
  const stop = () => ac.abort();
  task.signal.addEventListener('abort', stop);
  task.stopP.then(stop);
  let head = [],
    size = 0,
    type = null,
    dem = null,
    w = null,
    raw = false;
  /** Biçim anlaşılana dek veriyi biriktirir; `last`: yayın bitti, artık karar ver. */
  const start = async (chunk, last) => {
    if (chunk) {
      head.push(chunk);
      size += chunk.length;
    }
    let got = [];
    try {
      if (dem) got = chunk ? dem.push(chunk) : [];
      else if (size >= 1024 || last) {
        const all = cat(head);
        type = sniff(all);
        dem = makeDemuxer(type);
        if (dem) got = dem.push(all);
        else raw = !!type || last || size > 65536;
      }
      if (dem && last) got.push(...dem.flush());
      if (dem?.unsupported?.size) raw = true;
    } catch (e) {
      if (e instanceof DrmError) throw e;
      raw = true;
    }
    if (!got.length && (last || size > 8 << 20)) raw = true;
    if (raw) await sink.write(cat(head));
    else if (got.length) {
      w = new Mp4Writer(sink);
      await w.begin();
      for (const b of got) await w.addBatch('v', b);
    } else return;
    head = [];
  };
  const rawName = () => name.replace(/\.[^.]+$/, `.${extOfMime(ctype) || type || 'mp4'}`);
  armRescue(task, sink, () => {
    if (w) sink.saveCopy(name, w.build());
    else if (raw) sink.saveCopy(rawName());
  });
  const feed = async (chunk) => {
    await task.gate();
    if (raw) await sink.write(chunk);
    else if (!w) await start(chunk, false);
    else for (const b of dem.push(chunk)) await w.addBatch('v', b);
  };
  watchIdle(task, () => task.bytes, stop);
  try {
    const r = await request(url, { referer, long: true, stream: true, signal: ac.signal, onBytes: (n) => task.addBytes(n), onChunk: feed });
    if (r.data?.length) await feed(r.data);
    task.cut = !task.stopped;
  } catch (e) {
    if (task.signal.aborted) throw new AbortedError();
    if (e instanceof DrmError || !size) throw task.stopped || task.cut ? new Error(L('Henüz veri gelmedi', 'No data has arrived yet')) : e;
    // Kopan yayında o ana kadar gelen kaybolmasın.
    if (!task.stopped && !task.cut)
      task.warn = L(
        `Yayın yarıda kesildi (${e.message}); o ana kadarki bölüm kaydedildi.`,
        `The stream was cut off (${e.message}). The part received so far was saved.`,
      );
  }
  if (!size) throw new Error(L('Kaydedilecek medya verisi bulunamadı', 'No media data found to save'));
  task.note = L('Dosya hazırlanıyor…', 'Preparing the file…');
  task.rescue = null;
  if (!w && !raw) await start(null, true);
  else if (w) for (const b of dem.flush()) await w.addBatch('v', b);
  if (w) {
    const { duration } = await w.finish();
    task.note = fmtTime(duration);
  } else {
    task.note = '';
    task.warn ||= rawWarning(1);
    name = rawName();
  }
  await sink.close(name, mimeOf(name.split('.').pop()));
}
