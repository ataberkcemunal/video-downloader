import { hookMse, mseList } from './capture.js';
import { HOST, IS_TOP, L, W } from './core/env.js';
import { extraMedia, shadowRoots } from './core/media-elements.js';
import { tasks } from './core/tasks.js';
import { wrap } from './core/util.js';
import { view } from './core/view.js';
import { hookNetwork } from './hooks.js';
import { listenFrames } from './items.js';
import { scheduleScan } from './scan.js';
import { saveSettings, settings } from './settings.js';
import { ui } from './ui/index.js';

function registerMenu() {
  if (IS_TOP) {
    const off = settings.disabled.includes(HOST);
    GM_registerMenuCommand(off ? L(`✅ ${HOST} için etkinleştir`, `✅ Enable on ${HOST}`) : L(`🚫 ${HOST} için kapat`, `🚫 Disable on ${HOST}`), () => {
      settings.disabled = off ? settings.disabled.filter((h) => h !== HOST) : [...settings.disabled, HOST];
      saveSettings();
      location.reload();
    });
    if (!off) GM_registerMenuCommand(L('🎬 Video panelini aç', '🎬 Open video panel'), () => ui.openPanel());
  }
}

function start() {
  Object.assign(view, { changed: () => ui.changed(), toast: (m) => ui.toast(m) });
  listenFrames();
  wrap(W.Element.prototype, 'attachShadow', (f, self, args) => { const r = Reflect.apply(f, self, args); shadowRoots.add(new WeakRef(r)); scheduleScan(); return r; });
  if (settings.mse) hookMse();
  hookNetwork();
  // DRM kullanan oynatıcıyı işaretle; bu akışlar bilerek indirilmez.
  document.addEventListener('encrypted', (e) => { for (const c of mseList) if (c.video() === e.target) { c.drm = true; ui.changed(); } }, true);
  for (const ev of ['loadedmetadata', 'play']) document.addEventListener(ev, scheduleScan, true);
  wrap(W.HTMLMediaElement.prototype, 'play', (f, self, args) => { if (!self.isConnected && self.localName === 'video') { extraMedia.add(self); scheduleScan(); } return Reflect.apply(f, self, args); });
  new MutationObserver(scheduleScan).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  let moved = 0;
  document.addEventListener('pointermove', (e) => { const t = Date.now(); if (t - moved > 120) { moved = t; ui.hover(e); } }, { capture: true, passive: true });
  W.addEventListener('beforeunload', (e) => { if (tasks.some((t) => t.active)) e.preventDefault(); });
  const boot = () => { ui.init(); scheduleScan(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();
}

if (W.document instanceof W.Document && W.document.contentType !== 'application/xml') {
  registerMenu();
  if (!settings.disabled.includes(HOST)) start();
}
/*@@TEST@@*/
