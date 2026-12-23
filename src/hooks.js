import { mseList } from './capture.js';
import { tag4 } from './core/bytes.js';
import { W } from './core/env.js';
import { absUrl, wrap } from './core/util.js';
import { addItem, typeOf } from './items.js';

const mseActive = () => mseList.some((c) => c.buffers.length);
const LINK_RE = /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mpd|mp4|webm|m4v|mov)(?:\?[^\s"'<>\\]*)?(?=["'\s<>\\]|$)/gi;
export function scanText(text) {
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
export function noteMedia(url, ctype, status) {
  const t = typeOf(url, ctype);
  if (t === 'direct' && (mseActive() || status === 404)) return; // MSE oynatıcısının parçaları
  if (t === 'direct') addItem({ type: t, url });
}
export function hookNetwork() {
  wrap(W, 'fetch', (f, self, args) => {
    const p = Reflect.apply(f, self, args);
    p.then((r) => {
      const ct = r.headers.get('content-type') || '', url = r.url || absUrl(String(args[0]?.url || args[0]));
      if (!r.ok || !url) return;
      const t = typeOf(url, ct), len = +r.headers.get('content-length') || 0;
      if (t === 'hls' || t === 'dash' || (/json|text\/plain|xml/i.test(ct) && len < 6e6)) r.clone().text().then((x) => sniffBody(url, x)).catch(() => {});
      else noteMedia(url, ct, r.status);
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
            else noteMedia(url, ct, self.status);
          } else noteMedia(url, ct, self.status);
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
        else if (t === 'direct' && (e.initiatorType === 'video' || e.initiatorType === 'audio' || !mseActive())) noteMedia(e.name, '', e.responseStatus);
      }
    }).observe({ type: 'resource', buffered: true });
  } catch { /* desteklenmiyor */ }
}
