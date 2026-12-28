import { L } from '../core/env.js';
import { absUrl } from '../core/util.js';

export function parseM3U8(text, base) {
  const attrs = (s) => {
    const o = {};
    for (const m of s.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) o[m[1]] = m[2].replace(/^"|"$/g, '');
    return o;
  };
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const variants = [],
    audios = [],
    subs = new Map(),
    segs = [];
  let inf = null,
    dur = 0,
    disc = 0,
    key = null,
    map = null,
    range = null,
    seq = 0,
    time = 0,
    live = true,
    target = 6,
    drm = false,
    gap = false;
  const lastEnd = {};
  const parseRange = (s, url) => {
    const [n, o] = s.split('@').map(Number);
    const from = Number.isFinite(o) ? o : lastEnd[url] || 0;
    lastEnd[url] = from + n;
    return [from, from + n - 1];
  };
  for (const l of lines) {
    const i = l.indexOf(':'),
      tag = l[0] === '#' ? (i < 0 ? l : l.slice(0, i)) : null,
      v = i < 0 ? '' : l.slice(i + 1);
    if (tag === '#EXT-X-STREAM-INF') inf = attrs(v);
    else if (tag === '#EXT-X-MEDIA') {
      const a = attrs(v);
      if (a.TYPE === 'AUDIO') {
        audios.push({
          group: a['GROUP-ID'],
          name: a.NAME || a.LANGUAGE || L('Ses', 'Audio'),
          lang: a.LANGUAGE || '',
          url: a.URI ? absUrl(a.URI, base) : null,
          def: a.DEFAULT === 'YES',
        });
      } else if (a.TYPE === 'SUBTITLES' && a.URI) {
        // Aynı altyazı her kalite grubunda yinelenebilir.
        const url = absUrl(a.URI, base),
          forced = a.FORCED === 'YES',
          k = [a.LANGUAGE, a.NAME, forced].join('|');
        if (url && !subs.has(k)) subs.set(k, { key: url, url, hls: true, lang: a.LANGUAGE || '', name: a.NAME || '', forced });
      }
    } else if (tag === '#EXTINF') dur = parseFloat(v) || 0;
    else if (tag === '#EXT-X-DISCONTINUITY') disc++;
    else if (tag === '#EXT-X-MEDIA-SEQUENCE') seq = parseInt(v, 10) || 0;
    else if (tag === '#EXT-X-TARGETDURATION') target = parseFloat(v) || 6;
    else if (tag === '#EXT-X-ENDLIST') live = false;
    else if (tag === '#EXT-X-PLAYLIST-TYPE' && v === 'VOD') live = false;
    else if (tag === '#EXT-X-GAP') gap = true;
    else if (tag === '#EXT-X-BYTERANGE') range = v;
    else if (tag === '#EXT-X-MAP') {
      const a = attrs(v),
        url = absUrl(a.URI, base);
      map = { url, range: a.BYTERANGE ? parseRange(a.BYTERANGE, url) : null, key };
    } else if (tag === '#EXT-X-KEY' || tag === '#EXT-X-SESSION-KEY') {
      const a = attrs(v);
      if (a.METHOD === 'NONE') key = null;
      else if (a.METHOD === 'AES-128' && (!a.KEYFORMAT || a.KEYFORMAT === 'identity')) key = { url: absUrl(a.URI, base), iv: a.IV || null };
      else drm = true;
    } else if (!tag) {
      const url = absUrl(l, base);
      if (inf) {
        const [w, h] = (inf.RESOLUTION || '').split('x').map(Number);
        variants.push({
          url,
          bw: +inf.BANDWIDTH || 0,
          avg: +inf['AVERAGE-BANDWIDTH'] || 0,
          w,
          h: h || 0,
          fps: +inf['FRAME-RATE'] || 0,
          codecs: inf.CODECS || '',
          audio: inf.AUDIO,
        });
        inf = null;
      } else {
        if (!gap && url) segs.push({ url, range: range ? parseRange(range, url) : null, dur, time, grp: disc, key, map, seq });
        seq++;
        time += dur;
        range = null;
        gap = false;
      }
    }
  }
  if (variants.length)
    return {
      master: true,
      variants: variants.sort((a, b) => b.h - a.h || b.fps - a.fps || b.bw - a.bw),
      audios,
      subs: [...subs.values()],
      drm,
    };
  return { master: false, segs, live, target, drm, duration: time };
}
