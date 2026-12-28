import { L } from './env.js';

export const languageIn = (code, locale) => {
  try {
    return new Intl.DisplayNames([locale], { type: 'language', fallback: 'none' }).of(code) || '';
  } catch {
    return '';
  }
};
/** Dil kodunun arayüz dilindeki adı; kod tanınmıyorsa boş. */
export const langName = (code) => {
  const ui = L('tr', 'en'),
    n = /^(und|mul|zxx|mis)$/i.test(code) ? '' : languageIn(code, ui);
  return n.charAt(0).toLocaleUpperCase(ui) + n.slice(1);
};
const NAMED = 'tr en de fr es pt it nl pl sv da no fi cs hu ro id vi ru uk bg ar fa he el hi th ja ko zh'.split(' ');
/** Sözcükler arasında İngilizcesi ya da kendi dilindeki adı geçen dil: "Turkish", "Türkçe" */
export const langFromWords = (words) => {
  const low = words.map((w) => w.toLowerCase());
  return NAMED.find((c) => [languageIn(c, 'en'), languageIn(c, c)].some((n) => low.includes(n.toLowerCase()))) || '';
};
/** Ses ya da altyazı izinin görünen adı. */
export const trackLabel = (x, fallback) => {
  const name = (x.name || '').trim(),
    lang = x.lang || langFromWords([name]),
    n = langName(lang);
  // Ad yalnızca dili yineliyorsa ("English", "en") dili arayüzün dilinde yaz; "English (CC)" gibi adlar kalsın.
  const same = [lang, languageIn(lang, 'en'), languageIn(lang, lang)].some((y) => y && y.toLowerCase() === name.toLowerCase());
  return (name && !(n && same) ? name : n) || x.lang || fallback;
};
/** Ses izinin görünen adı; sitelerin sık kullandığı "Original Audio" arayüzün dilinde yazılır. */
export const audioLabel = (a, fallback) =>
  /^(the )?original([ -]?(audio|sound|language|version|track))?$/i.test((a.name || '').trim())
    ? [L('Özgün ses', 'Original audio'), langName(a.lang)].filter(Boolean).join(' · ')
    : trackLabel(a, fallback);
/** İzin sonraki videolarda aranacak dili; bilinmiyorsa adı ("Original Audio"). */
export const trackKey = (x) => (langName(x.lang) ? x.lang : langFromWords([(x.name || '').trim()]) || (x.name || '').trim());
/** Hatırlanan dile uyan izin sırası: önce birebir (pt-BR), sonra aynı dil (pt). Yoksa -1. */
export const findTrack = (list, key) => {
  if (!key) return -1;
  const keys = list.map((x) => trackKey(x).toLowerCase()),
    k = key.toLowerCase(),
    base = (s) => (langName(s) ? s.split(/[-_]/)[0] : s);
  const exact = keys.indexOf(k);
  return exact >= 0 ? exact : keys.findIndex((x) => x && base(x) === base(k));
};
