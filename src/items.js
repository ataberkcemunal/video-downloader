import { IS_TOP, L, W } from './core/env.js';
import { media } from './core/media-elements.js';
import { getText, probe } from './core/net.js';
import { DrmError, extOf, fmtSize, isHttp } from './core/util.js';
import { view } from './core/view.js';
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
    if (old.maybe && !x.maybe) { old.maybe = false; view.changed(); }
    if (x.text && !old.text) { old.text = x.text; if (old.state !== 'ok') { old.state = 'new'; resolveItem(old); } }
    return;
  }
  if (items.size > 150) { const k = [...items].find(([, i]) => i.maybe) || [...items][0]; items.delete(k[0]); }
  const it = { key, state: 'new', title: document.title, page: location.href, referer: location.href, at: Date.now(), opt: 0, aud: 0, ...x };
  items.set(key, it);
  if (!IS_TOP && !it.maybe) { try { W.top.postMessage({ __videoYakalayici: 1, type: it.type, url: it.url, title: it.title, text: it.text?.slice(0, 1e6) }, '*'); } catch { /* üst çerçeveye ulaşılamıyor */ } }
  if (it.text) resolveItem(it);
  view.changed();
}
/** iframe'lerde bulunan adresleri üst sayfada toplar. */
export function listenFrames() {
  if (IS_TOP) {
    W.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || d.__videoYakalayici !== 1 || !['hls', 'dash', 'direct'].includes(d.type) || !isHttp(d.url)) return;
      // Çerçevenin yalnızca kaynağı bilinir; Referer olarak o kullanılır.
      addItem({ type: d.type, url: d.url, text: typeof d.text === 'string' ? d.text : undefined, title: document.title || String(d.title || ''), referer: isHttp(e.origin) ? `${e.origin}/` : location.href, frame: isHttp(e.origin) ? new URL(e.origin).hostname : '', win: e.source });
    });
  }
}

const codecName = (c) => (/avc[13]/.test(c) ? 'H.264' : /hvc1|hev1|dvh/.test(c) ? 'H.265' : /vp0?9/.test(c) ? 'VP9' : /av01/.test(c) ? 'AV1' : '');
const optLabel = (o, dur) => [o.h ? `${o.h}p${o.fps > 31 ? Math.round(o.fps) : ''}` : o.bw ? `${Math.round(o.bw / 1000)} kbps` : L('Özgün kalite', 'Original quality'), codecName(o.codecs || ''), dur && (o.avg || o.bw) ? `~${fmtSize(((o.avg || o.bw) * dur) / 8)}` : ''].filter(Boolean).join(' · ');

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
    view.changed();
  })());
}
/** Seçili kalite için kullanılabilir ses izleri */
export const audiosFor = (it) => {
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
export async function buildSources(it) {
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

// ── Hangi kayıt hangi videoya ait? ──
export const srcItem = (v) => { for (const u of [v.currentSrc, v.src, ...[...v.querySelectorAll('source')].map((s) => s.src)]) { const i = u && items.get(u.split('#')[0]); if (i) return i; } return null; };
/** Manifestin süresi ve en-boy oranı bu videoyla uyuşuyor mu? */
export function fits(it, v) {
  if (it.maybe || it.frame || it.state !== 'ok' || !it.opts || v.localName !== 'video') return false;
  if (it.live ? isFinite(v.duration) : !(Math.abs(v.duration - it.duration) < 0.5)) return false;
  const o = it.opts[0];
  return !o.w || !o.h || !v.videoWidth || Math.abs((o.w / o.h) / (v.videoWidth / v.videoHeight) - 1) < 0.04;
}
/** Birden çok aday varsa tahmin etmez, null döner: yanlış video indirmektense oynatıcı akışı kullanılır. */
export function streamItem(v) {
  const c = [...items.values()].filter((i) => fits(i, v));
  return c.length === 1 && media().filter((x) => fits(c[0], x)).length === 1 ? c[0] : null;
}
export const itemOf = (v) => srcItem(v) || streamItem(v);
export function videoOf(it) {
  if (it.type === 'mse') return it.video();
  if (it.type === 'record') return it.el;
  return media().find((v) => itemOf(v) === it) || null;
}
