import { L, nativeFetch } from './core/env.js';
import { findTrack, langFromWords, langName, trackKey, trackLabel } from './core/lang.js';
import { getText, request } from './core/net.js';
import { mimeOf } from './core/sinks.js';
import { pool } from './core/tasks.js';
import { absUrl, extOf, isHttp } from './core/util.js';
import { view } from './core/view.js';
import { decrypt, probeStart } from './download.js';
import { parseM3U8 } from './manifest/m3u8.js';
import { detectLanguage } from './media/language.js';
import { saveSetting, settings } from './settings.js';
import { CueReader, decodeText, isSubtitle, isThumbs, joinCues, parseText, toSrt, wrapTicks } from './media/cues.js';

/**
 * Altyazı kaydı: { key, lang, name, forced, url | segs | text, hls }
 * Üç kaynaktan gelir: yayın listesi (HLS/DASH), `<track>` etiketi ve oynatıcının yüklediği dosyalar.
 */
export const SUB_EXT = /^(vtt|srt|ttml|dfxp)$/;
const NOT_SUBS = /thumb|sprite|storyboard|chapter|preview/i;

/** Dosya adından dil: film.tr.vtt, subs/en-US.srt, ?lang=de */
export function langOf(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return '';
  }
  for (const k of ['lang', 'language', 'srclang', 'hl', 'locale']) {
    const v = u.searchParams.get(k);
    if (v && langName(v)) return v;
  }
  const m = /(?:^|[._\-\s/])([a-z]{2,3}(?:[-_][A-Z]{2}|-[A-Z][a-z]{3})?)$/.exec(decodeName(u.pathname).replace(/\.[^.]+$/, ''));
  const code = m?.[1].replace('_', '-');
  if (code && langName(code)) return code;
  // Dil adı açık yazılmış: Turkish.vtt, film_english_1.srt
  return langFromWords(
    decodeName(u.pathname)
      .split('/')
      .pop()
      .split(/[^\p{L}]+/u),
  );
}
const decodeName = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
export const subLabel = (s) => {
  const full = trackLabel(s, L('Altyazı', 'Subtitle'));
  return full + (s.forced && !/forced|zorunlu/i.test(full) ? L(' (zorunlu)', ' (forced)') : '');
};

// ── Oynatıcının yüklediği ya da sayfanın ayarlarında geçen dosyalar ──
const found = new Map();
/** İçeriği okununca altyazı olmadığı anlaşılan adresler: küçük resim listeleri ve yayın parçaları */
const rejected = new Set();
const pageOf = () => location.href.split('#')[0];
export function addSub(x) {
  if (!isHttp(x.url) || NOT_SUBS.test(x.url.split(/[?#]/)[0].split('/').pop())) return;
  const key = x.url.split('#')[0],
    old = found.get(key);
  if (x.text?.includes('\uFFFD')) x = { ...x, text: '' }; // UTF-8 değilmiş; indirirken doğru kodlamayla okunur
  if (rejected.has(key)) return;
  if (old) {
    old.text ||= x.text;
    old.name ||= x.name;
    old.lang ||= x.lang;
    old.page = pageOf();
    return;
  }
  if (found.size > 300) found.delete(found.keys().next().value);
  found.set(key, { name: '', forced: false, page: pageOf(), ...x, key, lang: x.lang || langOf(x.url) });
  view.changed();
}
/** Yüklenen gövde altyazıysa kaydeder. */
export function sniffSub(url, text) {
  if (!isSubtitle(text)) return false;
  if (/<(?:\w+:)?tt[\s>]/.test(text.slice(0, 3000))) addSub({ url, text });
  else {
    const { cues, map } = parseText(text);
    // Zaman eşlemesi olan dosya, HLS parçasıdır.
    if (map || isThumbs(cues)) {
      if (rejected.size > 1000) rejected.clear();
      rejected.add(url.split('#')[0]);
      found.delete(url.split('#')[0]);
    } else if (cues.length) addSub({ url, text });
  }
  return true;
}
const SUB_RE = /["']([^"'\s<>\\]{1,2000}\.(?:vtt|srt|ttml|dfxp)(?:\?[^"'\s<>\\]*)?)["']/gi;
/** JSON yanıtında ya da sayfa betiğindeki altyazı adresleri; dil ve ad, aynı nesnenin öbür alanlarından okunur. */
export function scanSubs(flat) {
  if (!/\.(vtt|srt|ttml|dfxp)/i.test(flat)) return;
  let n = 0;
  for (const m of flat.matchAll(SUB_RE)) {
    if (++n > 60) break;
    const from = Math.max(flat.lastIndexOf('{', m.index), m.index - 400),
      to = flat.indexOf('}', m.index);
    const inside = flat.lastIndexOf('}', m.index) < from; // adres bir nesnenin içinde mi?
    const near = inside ? flat.slice(from, to < 0 ? m.index + 400 : Math.min(to, m.index + 400)) : '';
    const field = (k) => new RegExp(`["']?\\b(?:${k})["']?\\s*:\\s*["']([^"']{1,60})["']`, 'i').exec(near)?.[1] || '';
    if (/thumbnail|chapter|metadata/i.test(field('kind'))) continue;
    const text = (s) => s.replace(/\\u([\da-f]{4})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)));
    const lang = field('srclang|language|lang|languageCode|language_code|langCode|lang_code|locale');
    addSub({
      url: absUrl(m[1]),
      name: text(field('label|name|title|languageName|language_name|langName|displayName|display_name')),
      lang: langName(lang) ? lang : '',
    });
  }
}
/** Okunan dosyalardan öğrenilenler: adres → { lang, text } */
const learned = new Map();
const reading = new Map();
/** Dili ancak dosya okununca anlaşılacak altyazı */
export const unread = (s) => !s.lang && !s.name && !s.segs && !s.hls && !learned.has(s.key);
/**
 * Adı ve dili bilinmeyen altyazıları okuyup dillerini metinden tanır; altyazı olmayanları ve kopyaları eler.
 * Sonuçlar birlikte açıklanır: açık seçim kutusu her dosyada yeniden kurulmasın.
 */
export function identify(subs, referer) {
  const fresh = subs.filter((s) => unread(s) && !reading.has(s.key));
  const read = async (s) => {
    const info = { lang: '', text: '', bad: false };
    try {
      const local = /^(blob|data):/.test(s.url);
      const text =
        s.text ||
        decodeText(local ? new Uint8Array(await (await nativeFetch(s.url)).arrayBuffer()) : (await request(s.url, { referer })).data);
      const { cues } = new CueReader('').read(new TextEncoder().encode(text), null);
      info.bad = !cues.length || isThumbs(cues);
      info.text = cues.map((c) => c.text).join('\n');
      info.lang = detectLanguage(info.text);
    } catch {
      /* okunamadı; dosya adıyla gösterilir */
    }
    return info;
  };
  if (fresh.length) {
    const all = Promise.all(fresh.map(read)).then((infos) => {
      infos.forEach((info, i) => {
        const { key } = fresh[i];
        if (info.bad) rejected.add(key);
        learned.set(key, info);
        reading.delete(key);
      });
      view.changed();
    });
    for (const s of fresh) reading.set(s.key, all);
  }
  return Promise.all(new Set(subs.map((s) => reading.get(s.key))));
}
/** Yalnızca numarası değişen üç ya da daha çok adres tek altyazının parçalarıdır. */
function files() {
  const all = [...found.values()].filter((s) => s.page === pageOf()),
    count = new Map(),
    shape = (s) => s.key.split('?')[0].replace(/\d+/g, '#');
  for (const s of all) count.set(shape(s), (count.get(shape(s)) || 0) + 1);
  return all.filter((s) => s.name || s.lang || count.get(shape(s)) < 3);
}

const trackSubs = (v) =>
  [...(v?.querySelectorAll('track') || [])]
    .filter((t) => /^(subtitles|captions)$/.test(t.kind) && /^(https?|blob|data):/.test(t.src) && t.src !== 'data:,WEBVTT') // hls.js'in boş izi
    .map((t) => ({ key: t.src, url: t.src, lang: t.srclang, name: t.label, forced: false }));

/**
 * Videonun altyazıları. `sure`: bu videoya ait olduğu kesin; `maybe`: sayfada birden çok video olduğundan kesin değil.
 * @param {any} it
 * @param {HTMLVideoElement} v
 * @param {boolean} alone Sayfadaki tek video mu?
 */
export function subsFor(it, v, alone) {
  if (it?.drm || it?.live || (v && v.duration === Infinity)) return { sure: [], maybe: [] };
  const own = [...(it?.subs || []), ...trackSubs(v)],
    keys = new Set(own.map((s) => s.key));
  // Listede altyazı varsa ağda görülen dosyalar çoğunlukla onun parçalarıdır.
  const rest = it?.subs?.length ? [] : files().filter((s) => !keys.has(s.key));
  const mine = (navigator.languages || []).map((l) => l.slice(0, 2).toLowerCase());
  const rank = (s) => {
    const i = mine.indexOf((s.lang || '').slice(0, 2).toLowerCase());
    return i >= 0 ? i : s.lang || s.name ? 99 : 100; // dili bilinmeyenler en sonda
  };
  const sort = (list) => {
    const seen = new Set();
    const fresh = (x) => !seen.has(x) && !!seen.add(x);
    return list
      .filter((s) => !rejected.has(s.key) && fresh(s.key) && (!learned.get(s.key)?.text || fresh(learned.get(s.key).text)))
      .map((s) => (s.lang || !learned.get(s.key)?.lang ? s : { ...s, lang: learned.get(s.key).lang }))
      .sort((a, b) => rank(a) - rank(b));
  };
  return alone ? { sure: sort([...own, ...rest]), maybe: [] } : { sure: sort(own), maybe: sort(rest) };
}

// ── Seçim ──
/** Videoda elle seçilen altyazı. Dil ayarlarda da hatırlanır; bu kayıt aynı dildeki seçenekleri ayırır. */
const chosen = new WeakMap();
/** Seçili altyazının anahtarı; `all` hepsi, boş ise hiçbiri. */
export function subChoice(list, v) {
  const key = v && chosen.get(v);
  if (key && list.some((s) => s.key === key)) return key;
  if (settings.subLang === 'all') return list.length > 1 ? 'all' : list[0]?.key || '';
  const full = list.filter((s) => !s.forced),
    from = findTrack(full, settings.subLang) >= 0 ? full : list;
  return from[findTrack(from, settings.subLang)]?.key || '';
}
export function chooseSub(list, v, key) {
  const s = list.find((x) => x.key === key);
  if (s) chosen.set(v, key);
  else chosen.delete(v);
  // Dili bilinmeyen altyazı yalnızca bu video için seçilir.
  if (!s || trackKey(s)) saveSetting({ subLang: s ? trackKey(s) : key });
}
export const pickSubs = (list, v) => {
  const key = subChoice(list, v);
  return key === 'all' ? list : list.filter((s) => s.key === key);
};

// ── İndirme ──
/** Altyazıyı indirip satırlarını verir. `it`: HLS saatini hizalamak için videonun kaydı. */
export async function readSub(task, sub, referer, it) {
  const reader = new CueReader(sub.lang),
    cues = [];
  let segs = [{ url: sub.url, time: 0 }];
  if (sub.segs) segs = sub.segs;
  else if (sub.hls) {
    const pl = parseM3U8(await getText(sub.url, { referer, signal: task.signal }), sub.url);
    segs = pl.segs;
  }
  if (!segs.length) throw new Error(L('Listede indirilecek parça yok', 'The playlist has no segments to download'));
  task.total = segs.length;
  const maps = new Map();
  const part = async (x, seg, optional) => {
    const d = await task.get(x.url, { range: x.range, referer, optional });
    return d && x.key ? decrypt(task, d, x.key, seg.seq, referer) : d;
  };
  const load = async (seg) => {
    if (sub.text) return { data: new TextEncoder().encode(sub.text) };
    if (/^(blob|data):/.test(seg.url)) return { data: new Uint8Array(await (await nativeFetch(seg.url)).arrayBuffer()) };
    const id = seg.map && `${seg.map.url}|${seg.map.range}`;
    if (id && !maps.has(id)) maps.set(id, part(seg.map, seg, false));
    // Altyazı listeleri videodan uzun olabilir; sondaki eksik parça hata değildir.
    const [init, data] = await Promise.all([id ? maps.get(id) : null, part(seg, seg, segs.length > 1)]);
    return { init, data };
  };
  let zero = null,
    missing = 0;
  await pool(task, segs, load, async (seg, { init, data }) => {
    task.done++;
    if (!data) {
      missing++;
      return;
    }
    if (missing)
      task.warn = L(
        'Altyazının bazı parçaları sunucuda bulunamadı; eksik satırlar olabilir.',
        'Some parts of the subtitle were missing on the server, so lines may be missing.',
      );
    const got = reader.read(data, init);
    let off = seg.off || 0;
    const mp4 = sub.hls && !!init;
    if (got.cues.length && (got.map || mp4)) {
      // HLS'te bu saatler videonun saatidir; kaydedilen dosya ise videonun ilk karesinden başlar.
      zero ??= await probeStart(task, it, referer);
      off = got.map ? wrapTicks(got.map.mpegts - zero * 90000) / 90000 - got.map.local : -zero;
    }
    for (const c of got.cues) cues.push({ start: c.start + off, end: c.end + off, text: c.text });
  });
  const list = joinCues(cues);
  if (!list.length)
    throw new Error(
      missing === segs.length
        ? L('Altyazı dosyası sunucuda bulunamadı', 'The subtitle file wasn’t found on the server')
        : L('Altyazı boş ya da biçimi tanınmıyor', 'The subtitle is empty or its format isn’t recognized'),
    );
  return list;
}
export async function saveSrt(cues, sink, name) {
  await sink.write(new TextEncoder().encode(toSrt(cues)));
  await sink.close(name, mimeOf('srt'));
}
export const downloadSub = async (task, sub, sink, name, referer, it) => saveSrt(await readSub(task, sub, referer, it), sink, name);
export const isSubUrl = (url) => SUB_EXT.test(extOf(url));
