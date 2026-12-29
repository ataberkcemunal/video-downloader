import { L } from './core/env.js';
import { media } from './core/media-elements.js';
import { getText, probe } from './core/net.js';
import { DrmError, extOf, fmtSize, isHttp, nextId } from './core/util.js';
import { view } from './core/view.js';
import { findTrack, trackKey } from './core/lang.js';
import { saveSetting, settings } from './settings.js';
import { sendToTop } from './frames.js';
import { parseM3U8 } from './manifest/m3u8.js';
import { parseMPD } from './manifest/mpd.js';

export const items = new Map();
const childUrls = new Set();
export const VIDEO_EXT = /^(mp4|m4v|webm|mov|mkv|avi|flv|ogv|wmv|3gp|mpg|mpeg|f4v)$/;
export const typeOf = (url, ctype = '') => {
  const e = extOf(url);
  if (e === 'm3u8' || e === 'm3u' || /mpegurl/i.test(ctype)) return 'hls';
  if (e === 'mpd' || /dash\+xml/i.test(ctype)) return 'dash';
  if (VIDEO_EXT.test(e) || (/^video\//i.test(ctype) && !/mp2t|iso\.segment/i.test(ctype) && !/^(ts|m4s|cmf[va])$/.test(e))) return 'direct';
  return null;
};
export function addItem(x) {
  if (!isHttp(x.url)) return;
  const key = x.url.split('#')[0];
  if (childUrls.has(key)) return;
  const old = items.get(key);
  if (old) {
    if (old.maybe && !x.maybe) {
      old.maybe = false;
      view.changed();
    }
    if (x.text && !old.text) {
      old.text = x.text;
      if (old.state !== 'ok') old.state = 'new';
    }
    return;
  }
  if (items.size > 150) {
    const k = [...items].find(([, i]) => i.maybe) || [...items][0];
    items.delete(k[0]);
  }
  const it = {
    key,
    state: 'new',
    title: document.title,
    page: location.href,
    referer: location.href,
    at: Date.now(),
    opt: 0,
    aud: null, // elle seçilen ses izi
    ...x,
  };
  items.set(key, it);
  if (!it.maybe) sendToTop(it);
  view.changed();
}
const codecName = (c) =>
  /avc[13]/.test(c) ? 'H.264' : /hvc1|hev1|dvh/.test(c) ? 'H.265' : /vp0?9/.test(c) ? 'VP9' : /av01/.test(c) ? 'AV1' : '';
/** Kalite seçeneğinin görünen adı ve kestirilen boyutu. `extra`: videonun bit hızına katılmamış sesinki */
const option = (o, dur = 0, extra = 0) => {
  const quality = o.h
      ? `${o.h}p${o.fps > 31 ? Math.round(o.fps) : ''}`
      : o.bw
        ? `${Math.round(o.bw / 1000)} kbps`
        : L('Özgün kalite', 'Original quality'),
    size = dur && (o.avg || o.bw) ? `~${fmtSize((((o.avg || o.bw) + extra) * dur) / 8)}` : '';
  return { ...o, quality, size, label: [quality, codecName(o.codecs || ''), size].filter(Boolean).join(' · ') };
};

/** Manifesti okuyup kalite seçeneklerini, dosyalarda boyutu öğrenir. */
export function resolveItem(it) {
  if (it.state === 'ok') return Promise.resolve();
  if (it.state === 'loading') return it.promise;
  it.state = 'loading';
  it.error = '';
  return (it.promise = (async () => {
    try {
      if (it.type === 'direct') {
        const p = await probe(it.url, it.referer);
        if (/^text\/|json|mpegurl/.test(p.type) && !p.ranged)
          throw new Error(L('Adres bir video dosyası değil', 'The address isn’t a video file'));
        it.size = p.size;
        it.ctype = p.type;
      } else {
        const text = it.text || (await getText(it.url, { referer: it.referer }));
        if (it.type === 'hls') {
          if (!/^\s*#EXTM3U/.test(text)) throw new Error(L('Geçerli bir m3u8 değil', 'Not a valid m3u8'));
          const pl = parseM3U8(text, it.url);
          it.drm = pl.drm;
          if (pl.master) {
            for (const u of [...pl.variants, ...pl.audios, ...pl.subs])
              if (u.url && u.url !== it.key) {
                childUrls.add(u.url);
                items.delete(u.url);
              }
            it.master = pl;
            it.subs = pl.subs;
            const m = parseM3U8(await getText(pl.variants[0].url, { referer: it.referer }), pl.variants[0].url);
            Object.assign(it, { duration: m.duration, live: m.live, drm: pl.drm || m.drm });
            it.opts = pl.variants.map((v) => option(v, m.live ? 0 : m.duration));
          } else
            Object.assign(it, {
              duration: pl.duration,
              live: pl.live,
              opts: [option({ url: it.url })],
            });
        } else {
          const mpd = parseMPD(text, it.url);
          Object.assign(it, { mpd, subs: mpd.subs, drm: mpd.drm, live: mpd.live, duration: mpd.duration });
          it.opts = mpd.videos.map((v) => option(v, mpd.duration, mpd.audios[0]?.bw));
        }
        const auds = it.mpd ? it.mpd.audios.map((a) => ({ ...a, rate: `${Math.round(a.bw / 1000)} kbps` })) : null;
        if (auds) it.audios = auds;
        if (it.mpd || it.master?.audios.length || it.type === 'hls')
          it.opts.push({ audioOnly: true, quality: L('Yalnızca ses', 'Audio only'), label: L('Yalnızca ses (M4A)', 'Audio only (M4A)') });
      }
      it.state = 'ok';
    } catch (e) {
      it.state = 'err';
      it.error = e.message;
    }
    view.changed();
  })());
}
/** Doğrudan adres, boyutu bildirilmeyen bir medya yayını mı? */
export const isLive = (it) =>
  it.type === 'direct' && it.state === 'ok' && !it.size && /^(video|audio)\/|\/ogg$|octet-stream/.test(it.ctype || '');
/** Sonu belli olmayan video: indirilmez, kaydedilir. Boyutu bilinen dosyanın yalnızca süre bilgisi eksiktir. */
export const isLiveVideo = (v) => v.duration === Infinity && !itemOf(v)?.size;
/** Seçili kalite için kullanılabilir ses izleri */
export const audiosFor = (it) => {
  if (it.mpd) return it.audios;
  if (!it.master) return [];
  const o = it.opts[it.opt],
    g = o?.audioOnly ? it.master.variants[0].audio : o?.audio;
  return it.master.audios.filter((a) => a.group === g).sort((a, b) => b.def - a.def);
};

/** Son yüklenen adresler; oynatıcı yalnızca çaldığı sesin parçalarını indirir. */
const loaded = new Map();
export function noteLoaded(url) {
  const key = url.split('#')[0];
  loaded.delete(key);
  loaded.set(key, nextId());
  if (loaded.size > 600) loaded.delete(loaded.keys().next().value);
}
/** Ses izinin sırası: elle seçilen, son seçilen dil, oynatıcıda çalan, sitenin varsayılanı. */
export function pickAudio(it, auds = audiosFor(it)) {
  if (auds[it.aud]) return it.aud;
  const known = findTrack(auds, settings.audioLang);
  if (known >= 0) return known;
  const last = auds.map((a) =>
    (a.url ? [a.url] : (a.segs || []).map((s) => s.url)).reduce((m, u) => Math.max(m, loaded.get(u?.split('#')[0]) || 0), 0),
  );
  const at = last.reduce((m, x) => Math.max(m, x), 0);
  return at ? last.indexOf(at) : 0;
}
export function chooseAudio(it, i) {
  const a = audiosFor(it)[i];
  it.aud = i;
  if (a && trackKey(a)) saveSetting({ audioLang: trackKey(a) });
}

async function hlsSource(key, url, accept, referer) {
  const pl = parseM3U8(await getText(url, { referer }), url);
  if (pl.drm) throw new DrmError();
  return { key, url, segs: pl.segs, live: pl.live, target: pl.target, accept };
}
export async function buildSources(it) {
  const o = it.opts[it.opt],
    auds = audiosFor(it),
    a = auds[pickAudio(it, auds)];
  const V = new Set(['video']),
    A = new Set(['audio']),
    AV = new Set(['video', 'audio']);
  if (it.mpd) {
    const fresh = (r) => r.segs.map((s) => ({ ...s }));
    const s = o.audioOnly ? [] : [{ key: 'v', segs: fresh(o), accept: a ? V : AV }];
    if (a) s.push({ key: 'a', segs: fresh(a), accept: A });
    return s;
  }
  const sep = a?.url;
  if (o.audioOnly)
    return [await hlsSource('a', sep || (it.master ? it.master.variants[it.master.variants.length - 1].url : it.url), A, it.referer)];
  const list = [await hlsSource('v', o.url, sep ? V : AV, it.referer)];
  if (sep) list.push(await hlsSource('a', sep, A, it.referer));
  return list;
}

/** Yayın listesini yeniden okuyup aynı kalite ve sesin kaynaklarını verir; adreslerin süresi dolunca kullanılır. */
export async function* renewSources(it) {
  const path = (u) => u.split(/[?#]/)[0],
    was = { ...it, aud: pickAudio(it) },
    o = it.opts[it.opt];
  // Oynatıcı listeyi yeni adresle yeniden yüklemiş olabilir.
  const later = [...items.values()].filter((x) => x.type === it.type && x.key !== it.key && path(x.url) === path(it.url)).reverse();
  for (const { url } of [it, ...later]) {
    if (!isHttp(url)) continue;
    const next = { ...was, url, text: '', state: 'new', master: null, mpd: null, opts: null, drm: false };
    await resolveItem(next);
    const n = next.opts?.[it.opt];
    if (next.state !== 'ok' || next.drm || next.opts.length !== it.opts.length || n.h !== o.h || n.bw !== o.bw) continue;
    if (audiosFor(next).length !== audiosFor(it).length) continue;
    yield await buildSources(next).catch(() => []);
  }
  // Ana liste artık açılmıyorsa kalitenin kendi listesi yeterli olabilir.
  if (!it.mpd) yield await buildSources(was).catch(() => []);
}
/** Eski parça adresi → yenisi. Listeler parça parça aynı değilse null: başka görüntü karışmasın. */
export function matchUrls(old, fresh) {
  const map = new Map();
  for (const a of old) {
    const b = fresh.find((s) => s.key === a.key);
    if (b?.segs.length !== a.segs.length) return null;
    for (const [i, x] of a.segs.entries()) {
      const y = b.segs[i];
      if (Math.abs((x.dur || 0) - (y.dur || 0)) > 0.01 || String(x.range) !== String(y.range) || !x.map !== !y.map || !x.key !== !y.key)
        return null;
      map.set(x.url, y.url);
      if (x.map) map.set(x.map.url, y.map.url);
      if (x.key) map.set(x.key.url, y.key.url);
    }
  }
  return map;
}

// ── Hangi kayıt hangi videoya ait? ──
export const srcItem = (v) => {
  for (const u of [v.currentSrc, v.src, ...[...v.querySelectorAll('source')].map((s) => s.src)]) {
    const i = u && items.get(u.split('#')[0]);
    if (i) return i;
  }
  return null;
};
/** Manifestin süresi ve en-boy oranı bu videoyla uyuşuyor mu? */
export function fits(it, v) {
  if (it.maybe || it.frame || it.state !== 'ok' || !it.opts || v.localName !== 'video') return false;
  if (it.live ? isFinite(v.duration) : !(Math.abs(v.duration - it.duration) < 0.5)) return false;
  const o = it.opts[0];
  return !o.w || !o.h || !v.videoWidth || Math.abs(o.w / o.h / (v.videoWidth / v.videoHeight) - 1) < 0.04;
}
/** Birden çok aday varsa tahmin etmez, null döner: yanlış video indirmektense oynatıcı akışı kullanılır. */
export function streamItem(v) {
  const c = [...items.values()].filter((i) => fits(i, v));
  return c.length === 1 && media().filter((x) => fits(c[0], x)).length === 1 ? c[0] : null;
}
export const itemOf = (v) => srcItem(v) || streamItem(v);
export const pageVideos = () =>
  media().filter(
    (v) => v.localName === 'video' && v.isConnected && (v.readyState > 0 || v.currentSrc || v.src || v.srcObject || srcItem(v)),
  );
export function videoOf(it) {
  if (it.type === 'mse') return it.video();
  if (it.type === 'record') return it.el;
  return media().find((v) => itemOf(v) === it) || null;
}
