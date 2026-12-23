/**
 * Sayfanın gerçek penceresi; betik yöneticisi yalıtılmış bir `window` verebilir.
 * @type {any}
 */
export const W = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
export const IS_TOP = W === W.top;
export const HOST = location.hostname;
const TURKISH = /^tr\b/i.test(navigator.language);
export const L = (tr, en) => (TURKISH ? tr : en);

// Sayfa bu işlevleri sonradan değiştirebilir; özgün hâllerini baştan sakla.
export const nativeFetch = W.fetch.bind(W);
export const nativeCreateURL = W.URL.createObjectURL.bind(W.URL);
export const nativeRevokeURL = W.URL.revokeObjectURL.bind(W.URL);
/** Yalnızca güvenli bağlamlarda (HTTPS, localhost) vardır. */
const subtle = W.crypto?.subtle;
export const aes = subtle && {
  importKey: subtle.importKey.bind(subtle),
  encrypt: subtle.encrypt.bind(subtle),
  decrypt: subtle.decrypt.bind(subtle),
  random: W.crypto.getRandomValues.bind(W.crypto),
};
