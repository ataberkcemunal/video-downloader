import { IS_TOP, W } from './core/env.js';
import { view } from './core/view.js';
import { settings } from './settings.js';

/*
 * Tampermonkey güncellemeyi kendi aralığıyla (varsayılanı uzun) denetler. Burada yalnızca yayındaki
 * sürüm numarasına bakılır ve haber verilir; kurulumu yine Tampermonkey, kullanıcının onayıyla yapar.
 */
const EVERY_MS = 15 * 60000;
const script = typeof GM_info === 'undefined' ? null : GM_info.script;
const open = W.open.bind(W); // sayfa sonradan değiştirebilir

/** a, b'den yeni mi? (1.10.0 > 1.9.0) */
export function isNewer(a, b) {
  const x = String(a).split('.').map(Number),
    y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
const load = () => ({ at: 0, latest: '', seen: '', ...GM_getValue('update', {}) });
const save = (patch) => GM_setValue('update', { ...load(), ...patch });

/** Kurulu olandan yeni bir sürüm yayındaysa numarası, değilse boş metin */
export function newVersion() {
  const { latest } = load();
  return settings.notify && script?.version && isNewer(latest, script.version) ? latest : '';
}
/** Haber her sürüm için bir kez gösterilir. */
export const shouldNotify = () => newVersion() !== '' && load().seen !== newVersion();
export const markSeen = () => save({ seen: newVersion() });
/** Kurulum adresini açar; Tampermonkey güncelleme sayfasını gösterir. */
export const installUpdate = () => void open(script.downloadURL, '_blank', 'noopener');

export function checkUpdate(now = Date.now()) {
  const url = script?.downloadURL;
  if (!IS_TOP || !settings.notify || !url || document.hidden) return;
  const { at } = load();
  if (now - at < EVERY_MS && at <= now) return;
  save({ at: now }); // önce yaz: açık sekmeler aynı anda sormasın
  GM_xmlhttpRequest({
    method: 'GET',
    url,
    headers: { Range: 'bytes=0-4095' }, // başlık bölümü yeter
    anonymous: true,
    nocache: true,
    timeout: 20000,
    onload: (r) => {
      const latest = r.status < 400 && /^\/\/ @version\s+(\d+(?:\.\d+)*)\s*$/m.exec(r.responseText || '')?.[1];
      if (!latest) return;
      save({ latest });
      view.changed();
    },
  });
}
