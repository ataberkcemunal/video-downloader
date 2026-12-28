import { IS_TOP, W, aes } from './core/env.js';
import { hostOf, isHttp } from './core/util.js';

/*
 * iframe'deki betik bulduğu adresi üst sayfadaki betiğe postMessage ile iletir. Mesajı sayfaların
 * kendisi de görür; bu yüzden içerik, yalnızca betiğin deposundaki anahtarla AES-GCM ile mühürlenir:
 * üst sayfa imzalı video adreslerini okuyamaz, kimse sahte kayıt gönderemez.
 * Güvensiz (HTTP) sayfalarda WebCrypto yoktur; mesajlar orada açık gider.
 */
const TAG = '__videoDownloader';
let keyPromise = null;
function sharedKey() {
  let raw = GM_getValue('frameKey', null);
  if (!Array.isArray(raw)) {
    raw = [...aes.random(new Uint8Array(32))];
    GM_setValue('frameKey', raw);
  }
  return aes.importKey('raw', new Uint8Array(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
const key = () => (keyPromise ||= sharedKey());

export async function sendToTop(item) {
  if (IS_TOP) return;
  const json = JSON.stringify({ type: item.type, url: item.url, title: item.title, text: item.text?.slice(0, 1e6) });
  try {
    if (!aes) {
      W.top.postMessage({ [TAG]: 1, json }, '*');
      return;
    }
    const iv = aes.random(new Uint8Array(12));
    W.top.postMessage({ [TAG]: 1, iv, data: await aes.encrypt({ name: 'AES-GCM', iv }, await key(), new TextEncoder().encode(json)) }, '*');
  } catch {
    /* üst çerçeveye ulaşılamıyor */
  }
}

/** iframe'lerde bulunan adresleri üst sayfada toplar. */
export function listenFrames(add) {
  if (!IS_TOP) return;
  if (aes) key(); // anahtar, iframe'ler açılmadan hazır olsun
  W.addEventListener('message', async (e) => {
    const m = e.data;
    if (!m || m[TAG] !== 1) return;
    let d;
    try {
      d = JSON.parse(aes ? new TextDecoder().decode(await aes.decrypt({ name: 'AES-GCM', iv: m.iv }, await key(), m.data)) : m.json);
    } catch {
      return;
    } // bizden değil
    if (!['hls', 'dash', 'direct'].includes(d.type) || !isHttp(d.url)) return;
    // Çerçevenin yalnızca kaynağı bilinir; Referer olarak o kullanılır.
    const web = isHttp(e.origin);
    add({
      type: d.type,
      url: d.url,
      text: d.text,
      title: document.title || String(d.title || ''),
      referer: web ? `${e.origin}/` : location.href,
      frame: web ? hostOf(e.origin) : '',
      win: e.source,
    });
  });
}

/** Çerçevede düğme gösterilince üst pencerelere bildirir; fareyi yeniden gören pencere haber verir. */
export function askLeave() {
  for (let w = W; w !== w.top;) {
    w = w.parent;
    w.postMessage({ [TAG]: 'over' }, '*');
  }
}

/**
 * Fare çerçeveden üst sayfaya geçince Chrome çerçeveye çıkış olayı göndermeyebilir; geçişi yalnızca üst
 * sayfa görür. Haber yalnızca bildirimde bulunan çerçeveye gider, sayfadaki öbür çerçeveler görmez.
 */
export function listenLeave(leave) {
  const over = new Set();
  W.addEventListener(
    'message',
    (e) => {
      const m = e.data?.[TAG];
      if (m !== 'over' && m !== 'out') return;
      e.stopImmediatePropagation();
      if (m === 'out') leave();
      else if (e.source) over.add(e.source);
    },
    true,
  );
  for (const n of ['pointerover', 'pointermove'])
    W.addEventListener(
      n,
      (e) => {
        if (!over.size || !e.isTrusted || e.target?.localName === 'iframe') return;
        for (const w of over) w.postMessage({ [TAG]: 'out' }, '*');
        over.clear();
      },
      { capture: true, passive: true },
    );
}
