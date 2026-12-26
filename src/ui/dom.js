import { W } from '../core/env.js';

// innerHTML kullanılmaz: Trusted Types uygulayan sitelerde (ör. YouTube) hata verir.
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('aria-') || k === 'role' || !(k in el)) el.setAttribute(k, v);
    else el[k] = v;
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false && x !== ''));
  return el;
}
const svgEl = (tag, attrs, ...kids) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};
const ICONS = {
  down: [['M12 3.5v11', 'M7.5 10.2 12 14.7l4.5-4.5'], ['M4.5 15.5v1.8a3.2 3.2 0 0 0 3.2 3.2h8.6a3.2 3.2 0 0 0 3.2-3.2v-1.8']],
  ok: [[], ['M5 12.8l4.6 4.6L19.2 7.4']],
  bad: [[], ['M12 5.5v8.2', 'M12 18.2v.01']],
  stop: [[], ['M8.5 7h7A1.5 1.5 0 0 1 17 8.5v7a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 15.5v-7A1.5 1.5 0 0 1 8.5 7z']],
  rec: [[], ['M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16z', 'M12 9.2a2.8 2.8 0 1 0 0 5.6a2.8 2.8 0 1 0 0-5.6z']],
  play: [[], ['M8.5 6.2v11.6a.6.6 0 0 0 .9.5l9-5.8a.6.6 0 0 0 0-1l-9-5.8a.6.6 0 0 0-.9.5z']],
  chev: [[], ['M6 9.5l6 6 6-6']],
};
/** Videonun gerçek çözünürlüğü; henüz yüklenmediyse boş. */
export const resOf = (v) => (v?.videoHeight ? `${v.videoHeight}p` : '');
export const icon = (name) =>
  svgEl(
    'svg',
    { viewBox: '0 0 24 24', 'aria-hidden': 'true' },
    svgEl('g', { class: 'a' }, ...ICONS[name][0].map((d) => svgEl('path', { d }))),
    ...ICONS[name][1].map((d) => svgEl('path', { d })),
  );
const RING = 2 * Math.PI * 13;
export const ring = () =>
  svgEl(
    'svg',
    { class: 'ring', viewBox: '0 0 30 28', 'aria-hidden': 'true' },
    svgEl('circle', { cx: 15, cy: 14, r: 13 }),
    svgEl('circle', { cx: 15, cy: 14, r: 13, 'stroke-dasharray': RING }),
  );
export const setRing = (el, p) => {
  const c = el.querySelector('.ring circle:last-child');
  if (c) c.setAttribute('stroke-dashoffset', RING * (1 - Math.min(1, Math.max(0.03, p))));
};

/** Öğeyi, sayfa ve iç kaydırma alanları kaysa da verilen konumda tutar (px sapma ölçülüp düzeltilir). */
export function placeAt(el, x, y) {
  const b = el.getBoundingClientRect();
  const dx = x - b.left,
    dy = y - b.top;
  if (Math.abs(dx) > 0.5) el.style.left = `${(el._x = (el._x || 0) + dx)}px`;
  if (Math.abs(dy) > 0.5) el.style.top = `${(el._y = (el._y || 0) + dy)}px`;
}
/** Videonun gerçekten görünen dikdörtgeni; iç kaydırma alanlarının dışında kalan kısım sayılmaz. */
export function visibleRect(v) {
  const r = v.getBoundingClientRect();
  let l = Math.max(0, r.left),
    t = Math.max(0, r.top),
    R = Math.min(document.documentElement.clientWidth || innerWidth, r.right),
    B = Math.min(innerHeight, r.bottom);
  for (
    let p = v.parentElement || v.getRootNode().host;
    p && p !== document.body && p !== document.documentElement;
    p = p.parentElement || p.getRootNode().host
  ) {
    if (getComputedStyle(p).overflow === 'visible') continue;
    const c = p.getBoundingClientRect();
    l = Math.max(l, c.left);
    t = Math.max(t, c.top);
    R = Math.min(R, c.right);
    B = Math.min(B, c.bottom);
  }
  return { w: R - l, h: B - t, left: l, top: t };
}
const parentOf = (n) => n.parentElement || n.getRootNode().host;
/** Noktada videoyu örten sabit/yapışkan sayfa öğesinin (başlık çubuğu, açılır pencere) alt kenarı; örten yoksa null. Oynatıcının kendi katmanları sayılmaz. */
export function coverBottom(v, x, y, own) {
  const hit = document.elementsFromPoint(x, y).find((n) => n !== own);
  if (!hit) return null;
  const line = new Set();
  for (let p = v; p; p = parentOf(p)) line.add(p);
  for (let p = hit; p && !line.has(p); p = parentOf(p))
    if (/fixed|sticky/.test(getComputedStyle(p).position))
      return Math.max(hit.getBoundingClientRect().bottom, p.getBoundingClientRect().bottom);
  return null;
}
/** Küçültülmüş bir çerçevede (tasarım önizlemesi gibi) arayüzün ekranda normal boyda görünmesi için gereken büyütme. Farklı kökenden çerçevenin ölçeği okunamaz; orada 1 döner. */
export function frameZoom() {
  let s = 1;
  try {
    for (let w = W, f; (f = w.frameElement); w = w.parent) if (f.offsetWidth) s *= f.getBoundingClientRect().width / f.offsetWidth;
  } catch {
    /* farklı köken */
  }
  return s > 0 && s < 0.9 ? Math.min(5, 1 / s) : 1;
}
/**
 * Adresi kopyalanan komutta tek bir değer olarak tutar. Windows'ta cmd tek tırnağı tanımaz, PowerShell çift
 * tırnak içinde `$` ve ters tırnağı işler; ikisinde de zararsız olması için bu karakterler yüzdeyle kodlanır.
 */
export const shellQuote = (s, windows = /Windows/.test(navigator.userAgent)) =>
  windows ? `"${s.replace(/["$`\s]/g, (c) => encodeURIComponent(c))}"` : `'${s.replace(/'/g, "'\\''")}'`;
export const fileOf = (u) => {
  try {
    return decodeURIComponent(new URL(u).pathname.split('/').pop()) || new URL(u).hostname;
  } catch {
    return u;
  }
};
