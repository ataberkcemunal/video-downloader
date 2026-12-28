import { blobUrls, mseList } from './capture.js';
import { media } from './core/media-elements.js';
import { absUrl, isHttp, nextId } from './core/util.js';
import { view } from './core/view.js';
import { scanText } from './hooks.js';
import { addItem, items, typeOf } from './items.js';
import { scanSubs } from './subtitles.js';

// ── DOM taraması ──
export const recordItems = new WeakMap();
export function scanDom() {
  for (const v of media()) {
    for (const u of [v.currentSrc, v.src, ...[...v.querySelectorAll('source')].map((s) => s.src)]) {
      if (isHttp(u)) addItem({ type: typeOf(u) || 'direct', url: u, el: new WeakRef(v) });
      else if (blobUrls.has(u) && !items.has(u)) {
        items.set(u, {
          key: u,
          type: 'blob',
          blob: blobUrls.get(u).blob,
          state: 'ok',
          title: document.title,
          at: Date.now(),
          size: blobUrls.get(u).blob.size,
        });
        view.changed();
      }
    }
    const opaque = v.srcObject || (/^blob:/.test(v.currentSrc) && !blobUrls.has(v.currentSrc));
    if (opaque && v.localName === 'video' && v.readyState >= 2 && !recordItems.has(v) && !mseList.some((c) => c.bytes && c.video() === v)) {
      recordItems.set(v, { key: `rec:${nextId()}`, type: 'record', el: v, state: 'ok' });
      view.changed();
    }
  }
}
/** Yalnızca panelde gösterilen olası adresler; pahalı olduğu için sadece panel açılırken aranır. */
export function scanLinks() {
  for (const m of /** @type {NodeListOf<HTMLMetaElement>} */ (
    document.querySelectorAll('meta[property^="og:video"],meta[name="twitter:player:stream"]')
  )) {
    const url = absUrl(m.content),
      t = typeOf(url);
    if (t) addItem({ type: t, url, maybe: true });
  }
  for (const a of /** @type {NodeListOf<HTMLAnchorElement>} */ (document.querySelectorAll('a[href]'))) {
    const t = typeOf(a.href);
    if (t) addItem({ type: t, url: a.href, title: a.textContent.trim().slice(0, 200) || document.title, page: '', maybe: true });
  }
  for (const s of document.querySelectorAll('script:not([src])')) scanText(s.textContent);
}
/** Oynatıcı ayarlarındaki altyazılar; menü açılınca aranır. */
export function scanScripts() {
  for (const s of document.querySelectorAll('script:not([src])'))
    if (s.textContent.length < 3e6) scanSubs(s.textContent.replace(/\\\//g, '/'));
}
let scanTimer = 0;
export function scheduleScan() {
  if (!scanTimer)
    scanTimer = setTimeout(() => {
      scanTimer = 0;
      scanDom();
    }, 600);
}
