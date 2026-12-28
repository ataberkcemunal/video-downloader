import { W } from './env.js';

export function parseXml(text) {
  let src = text;
  // Trusted Types zorunlu sayfalarda DOMParser yalnızca politika üzerinden çalışır.
  try {
    if (W.trustedTypes)
      src = W.trustedTypes.createPolicy(`vy-${Math.random().toString(36).slice(2)}`, { createHTML: (s) => s }).createHTML(text);
  } catch {
    /* politika izinli değil, düz metni dene */
  }
  return new DOMParser().parseFromString(src, 'application/xml');
}
