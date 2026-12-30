import { safeName } from './core/util.js';

/**
 * Menüde elle yazılan adlar. Aynı öğeye başka bir video yüklenince ya da sayfa değişince ad geçersiz olur:
 * sonraki video öncekinin adını almasın.
 * @type {WeakMap<any, { text: string, page: string, src: string }>}
 */
const typed = new WeakMap();
const MEDIA_EXT = /\.(mp4|m4v|webm|mov|mkv|avi|ts|m4a|mp3|srt)$/i;
const titleFor = (it) => safeName(!it || it.page === location.href ? document.title : it.title);

/** Elle yazılmış ve hâlâ geçerli olan ad; yoksa boş. */
export function typedName(v) {
  const x = v && typed.get(v);
  if (!x) return '';
  x.src ||= v.currentSrc; // ad, video yüklenmeden yazılmış olabilir
  if (x.page === location.href && x.src === v.currentSrc) return x.text;
  typed.delete(v);
  return '';
}
/** Boş ya da değişmemiş ad, varsayılana döner. */
export function rename(v, it, text) {
  if (text.trim() && text !== titleFor(it)) typed.set(v, { text, page: location.href, src: v.currentSrc });
  else typed.delete(v);
}
/** Menüdeki ad kutusunda görünen metin */
export const shownName = (v, it) => typedName(v) || titleFor(it);
/** Dosyanın uzantısız adı. Kalite etiketi yalnızca varsayılan ada eklenir; elle yazılan ad olduğu gibi kullanılır. */
export function fileName(v, it = null, height = 0) {
  const own = typedName(v).trim().replace(MEDIA_EXT, '');
  return own ? safeName(own) : `${titleFor(it)}${height ? ` [${height}p]` : ''}`;
}
