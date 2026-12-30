import { rescueAll } from './core/rescue.js';
import { hookMse, mseList, releaseMemory } from './capture.js';
import { HOST, IS_TOP, L, W } from './core/env.js';
import { encrypted, extraMedia, media, shadowRoots } from './core/media-elements.js';
import { tasks } from './core/tasks.js';
import { wrap } from './core/util.js';
import { view } from './core/view.js';
import { hookNetwork } from './hooks.js';
import { listenFrames, listenLeave } from './frames.js';
import { addItem, items } from './items.js';
import { scheduleScan } from './scan.js';
import { setDisabled, settings } from './settings.js';
import { ui } from './ui/index.js';
import { checkUpdate } from './update.js';

function registerMenu() {
  const off = settings.disabled.includes(HOST);
  // iframe'de kapatılan site de yeniden açılabilsin; kendi menüsü ancak buradan görünür.
  if (IS_TOP || off) {
    GM_registerMenuCommand(
      off ? L(`✅ ${HOST} için etkinleştir`, `✅ Enable on ${HOST}`) : L(`🚫 ${HOST} için kapat`, `🚫 Disable on ${HOST}`),
      () => {
        setDisabled(HOST, !off);
        location.reload();
      },
    );
    if (!off) GM_registerMenuCommand(L('🎬 Video panelini aç', '🎬 Open video panel'), () => ui.openPanel());
  }
}

/** DRM kullanan oynatıcıyı işaretler; olaylar gölge kökten dışarı çıkmadığından her kök ayrı dinlenir. */
function watchDrm(root) {
  root.addEventListener(
    'encrypted',
    (e) => {
      encrypted.add(e.target);
      for (const c of mseList) if (c.video() === e.target) c.drm = true;
      ui.changed();
    },
    true,
  );
  // Aynı öğeye yeni bir video yüklenince işaret kalkar.
  root.addEventListener('loadstart', (e) => encrypted.delete(e.target), true);
}

function start() {
  Object.assign(view, {
    changed: () => ui.changed(),
    toast: (m) => ui.toast(m),
    say: (m) => ui.say(m),
    forget: (key) => {
      items.delete(key);
      ui.changed();
    },
  });
  listenFrames(addItem);
  wrap(W.Element.prototype, 'attachShadow', (f, self, args) => {
    const r = Reflect.apply(f, self, args);
    shadowRoots.add(r);
    watchDrm(r);
    scheduleScan();
    return r;
  });
  if (settings.mse) hookMse();
  hookNetwork();
  watchDrm(document);
  for (const ev of ['loadedmetadata', 'play']) document.addEventListener(ev, scheduleScan, true);
  wrap(W.HTMLMediaElement.prototype, 'play', (f, self, args) => {
    if (!self.isConnected && self.localName === 'video') {
      extraMedia.add(self);
      scheduleScan();
    }
    return Reflect.apply(f, self, args);
  });
  setInterval(() => releaseMemory(media()), 15000);
  new MutationObserver(scheduleScan).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  ui.keepHover();
  ui.watchOutside();
  ui.guardTyping();
  listenLeave(() => ui.leave());
  checkUpdate();
  document.addEventListener('visibilitychange', () => checkUpdate());
  let moved = 0,
    onUi = false;
  // Dokunmatik ekranda gezinme yoktur; dokunulan videonun düğmesi gösterilir.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType !== 'mouse') ui.hover(e);
    },
    { capture: true, passive: true },
  );
  document.addEventListener(
    'pointermove',
    (e) => {
      const t = Date.now(),
        on = e.target === ui.host;
      // Düğmeye giriş ve çıkış seyreltilmez; kaçan çıkış düğmeyi takılı bırakır.
      if (t - moved > 120 || on !== onUi) {
        moved = t;
        onUi = on;
        ui.hover(e);
      } else {
        // Seyreltilen son hareket de işlensin; fare videodan hızla çıkıp durunca düğme kalmasın.
        clearTimeout(ui.lateTimer);
        ui.lateTimer = setTimeout(() => ui.hover(e), 120);
      }
    },
    { capture: true, passive: true },
  );
  W.addEventListener('beforeunload', (e) => {
    rescueAll();
    if (tasks.some((t) => t.active)) e.preventDefault();
  });
  scheduleScan();
}

if (W.document instanceof W.Document && W.document.contentType !== 'application/xml') {
  registerMenu();
  if (!settings.disabled.includes(HOST)) start();
}
/*@@TEST@@*/
