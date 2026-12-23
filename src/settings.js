export const DEFAULTS = { threads: 6, askWhere: false, mse: true, mseLimitMB: 1024, disabled: [] };
export const settings = { ...DEFAULTS, ...GM_getValue('settings', {}) };
export const saveSettings = () => GM_setValue('settings', settings);

