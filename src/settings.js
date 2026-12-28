export const DEFAULTS = {
  threads: 6,
  askWhere: false,
  mse: true,
  mseLimitMB: 1024,
  notify: true,
  audioLang: '',
  subLang: '',
  embedSubs: false,
  disabled: [],
};
export const LIMITS = { threads: [1, 16], mseLimitMB: [100, 8192] };

export function clampSetting(k, value) {
  const [min, max] = LIMITS[k];
  return Math.min(max, Math.max(min, Math.round(Number(value)) || DEFAULTS[k]));
}
/** Depodaki kayıt eski ya da bozuk olabilir; türü tutmayan alan varsayılana döner. */
function load() {
  const raw = GM_getValue('settings', null) || {},
    out = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (typeof raw[k] === typeof DEFAULTS[k]) out[k] = raw[k];
  for (const k of Object.keys(LIMITS)) out[k] = clampSetting(k, out[k]);
  out.disabled = Array.isArray(out.disabled) ? out.disabled.filter((x) => typeof x === 'string') : [];
  return out;
}
export const settings = load();
/** Yalnızca değişen alanı yazar; başka sekmede yapılan ayar ezilmez. */
export function saveSetting(patch) {
  GM_setValue('settings', { ...load(), ...patch });
  Object.assign(settings, patch);
}
export const setDisabled = (host, off) => {
  const list = load().disabled.filter((x) => x !== host);
  saveSetting({ disabled: off ? [...list, host] : list });
};
