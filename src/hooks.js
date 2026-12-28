import { mseList } from './capture.js';
import { tag4 } from './core/bytes.js';
import { W } from './core/env.js';
import { absUrl, readText, wrap } from './core/util.js';
import { addItem, noteLoaded, typeOf } from './items.js';
import { isSubUrl, scanSubs, sniffSub } from './subtitles.js';

const MAX_TEXT = 6e6;
const mseActive = () => mseList.some((c) => c.buffers.length);
const LINK_RE = /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mpd|mp4|webm|m4v|mov)(?:\?[^\s"'<>\\]*)?(?=["'\s<>\\]|$)/gi;
export function scanText(text) {
  if (text.length > MAX_TEXT || !/\.(m3u8|mpd|mp4|webm|m4v|mov|vtt|srt|ttml|dfxp)/i.test(text)) return;
  const flat = text
    .replace(/\\u002f/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/&amp;/g, '&');
  scanSubs(flat);
  let n = 0;
  for (const m of flat.matchAll(LINK_RE)) {
    if (++n > 40) break;
    const t = typeOf(m[0]);
    if (t) addItem({ type: t, url: m[0], maybe: true });
  }
}
function sniffBody(url, text) {
  const head = text.slice(0, 500);
  if (/^\s*#EXTM3U/.test(head)) addItem({ type: 'hls', url, text });
  else if (/<MPD[\s>]/.test(head) || (/^\s*<\?xml/.test(head) && /<MPD[\s>]/.test(text.slice(0, 3000))))
    addItem({ type: 'dash', url, text });
  else if (/^\s*[[{]/.test(head)) scanText(text);
  else sniffSub(url, text);
}
const TEXTY = /mpegurl|dash\+xml|json|vtt|subrip|ttml|text\/(plain|xml)|application\/(xml|octet-stream)|^$/i;
export function noteMedia(url, ctype, status) {
  const t = typeOf(url, ctype);
  if (t === 'direct' && (mseActive() || status === 404)) return; // MSE oynatıcısının parçaları
  if (t === 'direct') addItem({ type: t, url });
}
export function hookNetwork() {
  wrap(W, 'fetch', (f, self, args) => {
    const p = Reflect.apply(f, self, args);
    p.then((r) => {
      const ct = r.headers.get('content-type') || '',
        url = r.url || absUrl(String(args[0]?.url || args[0]));
      if (!r.ok || !url) return;
      const t = typeOf(url, ct),
        len = +r.headers.get('content-length') || 0;
      // Uzunluğu bildirilmeyen akış (sohbet, günlük) sonsuz sürebilir: sınıra gelince bırak.
      if (t === 'hls' || t === 'dash' || ((/json|text\/plain|xml|vtt|subrip/i.test(ct) || isSubUrl(url)) && len < MAX_TEXT))
        readText(r.clone(), MAX_TEXT)
          .then((x) => {
            if (x) sniffBody(url, x);
          })
          .catch(() => {});
      else noteMedia(url, ct, r.status);
    }).catch(() => {});
    return p;
  });
  const XP = W.XMLHttpRequest?.prototype;
  const opened = new WeakMap(); // XHR → son açılan adres; aynı nesne defalarca açılabilir
  const onLoad = ({ target: x }) => {
    try {
      const url = x.responseURL || absUrl(opened.get(x)),
        ct = x.getResponseHeader('content-type') || '',
        kind = x.responseType;
      if (x.status >= 400 || !url) return;
      if (+x.getResponseHeader('content-length') > MAX_TEXT) {
        noteMedia(url, ct, x.status);
        return;
      }
      if (kind === '' || kind === 'text') {
        if (TEXTY.test(ct) || typeOf(url, ct) || isSubUrl(url)) sniffBody(url, x.responseText);
      } else if (kind === 'json') {
        if (x.response) scanText(JSON.stringify(x.response));
      } else if (kind === 'arraybuffer' && x.response) {
        const head = new Uint8Array(x.response, 0, Math.min(400, x.response.byteLength));
        if (/^(#EXT|WEBV)$/.test(tag4(head, 0)) || typeOf(url, ct) === 'dash' || isSubUrl(url))
          sniffBody(url, new TextDecoder().decode(x.response));
        else noteMedia(url, ct, x.status);
      } else noteMedia(url, ct, x.status);
    } catch {
      /* yoksay */
    }
  };
  wrap(XP, 'open', (f, self, args) => {
    const out = Reflect.apply(f, self, args);
    try {
      if (!opened.has(self)) self.addEventListener('load', onLoad);
      opened.set(self, String(args[1]));
    } catch {
      /* yoksay */
    }
    return out;
  });
  try {
    new PerformanceObserver((l) => {
      for (const e of /** @type {PerformanceResourceTiming[]} */ (l.getEntries())) {
        const t = typeOf(e.name);
        noteLoaded(e.name);
        if (t === 'hls' || t === 'dash') addItem({ type: t, url: e.name });
        else if (t === 'direct' && (e.initiatorType === 'video' || e.initiatorType === 'audio' || !mseActive()))
          noteMedia(e.name, '', e.responseStatus);
      }
    }).observe({ type: 'resource', buffered: true });
  } catch {
    /* desteklenmiyor */
  }
}
