import { cat, u64, zeros } from './core/bytes.js';
import { L, aes } from './core/env.js';
import { getText, probe, request } from './core/net.js';
import { BlobSink, mimeOf } from './core/sinks.js';
import { pool } from './core/tasks.js';
import { AbortedError, DrmError, fmtTime, sleep } from './core/util.js';
import { parseM3U8 } from './manifest/m3u8.js';
import { makeDemuxer, sniff } from './media/index.js';
import { Mp4Demuxer } from './media/mp4-demuxer.js';
import { Mp4Writer } from './media/mp4-writer.js';
import { tsStart } from './media/ts.js';
import { settings } from './settings.js';

// ── Segment indirme (HLS + DASH) ──
async function decrypt(task, data, key, seq, referer) {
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
    const { ranged, size } = await probe(s.url, referer, task.signal);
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
export async function downloadStreams(task, sources, sink, name, referer) {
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
  if (anyLive) task.live = true;

  const merged = () => sources.flatMap((src) => src.segs.map((seg) => ({ src, seg }))).sort((a, b) => a.seg.time - b.seg.time);
  let lost = 0;
  async function* jobs() {
    yield* merged();
    for (const s of sources) s.lastSeg = s.segs[s.segs.length - 1];
    while (sources.some((s) => s.live) && !task.stopped && !task.signal.aborted) {
      await Promise.race([sleep(Math.max(1000, sources[0].target * 500)), task.stopP]);
      for (const s of sources) {
        s.segs = [];
        if (!s.live || task.stopped) continue;
        let pl;
        try {
          pl = parseM3U8(await getText(s.url, { referer, signal: task.signal }), s.url);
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
    sources.forEach((s, i) => {
      s.sink = i ? new BlobSink() : sink;
      s.name = `${base}${i ? L('.ses', '.audio') : ''}.${ext[s.type] || 'ts'}`;
    });
    task.warn =
      sources.length > 1
        ? L(
            'Kodek birleştirmeye uygun değil; ses ve görüntü ayrı dosyalara kaydedildi.',
            'This codec can’t be merged, so audio and video were saved as separate files.',
          )
        : L(
            'Kodek MP4’e çevrilemedi; özgün biçimiyle kaydedildi (VLC ile açılır).',
            'This codec can’t be converted to MP4, so the original format was saved (opens in VLC).',
          );
    await pool(task, jobs(), load, async ({ src, seg }, v) => {
      seg.p = null;
      task.done++;
      if (!v) return;
      if (v.map && v.map.id !== src.mapId) {
        src.mapId = v.map.id;
        await src.sink.write(v.map.data);
      }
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
  });
  for (const src of sources)
    if (src.dem) for (const b of src.dem.flush()) await w.addBatch(src.key, keepKinds(b, src.accept), src.shift || 0);
  if (missing)
    task.warn = L(
      `${missing} parça sunucuda bulunamadı; kayıtta kısa atlamalar olabilir.`,
      `${missing} ${missing === 1 ? 'segment was' : 'segments were'} missing on the server, so the file may have short gaps.`,
    );
  task.note = L('Dosya hazırlanıyor…', 'Preparing the file…');
  const { duration } = await w.finish();
  task.note = fmtTime(duration);
  await sink.close(name, mimeOf(name.split('.').pop()));
}

// ── Doğrudan dosya ──
const NOT_MEDIA = /^(text\/(html|css|javascript)|application\/(json|xml|javascript))/i;
export async function downloadDirect(task, url, sink, name, referer) {
  const { ranged, size, type } = await probe(url, referer, task.signal);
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
    const r = await request(url, {
      referer,
      long: true,
      signal: task.signal,
      onBytes: (n) => task.addBytes(n),
      onChunk: async (c) => {
        await task.gate();
        await sink.write(c);
      },
    });
    if (r.data?.length) await sink.write(r.data);
  }
  await sink.close(name, mimeOf(name.split('.').pop()));
}
