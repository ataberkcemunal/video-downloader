import { IS_TOP, L, W } from '../core/env.js';
import { tasks } from '../core/tasks.js';
import { fmtSize, fmtTime } from '../core/util.js';
import { pageVideos } from '../items.js';
import { scanDom, scanLinks } from '../scan.js';
import { h, icon, visibleRect } from './dom.js';
import { CSS } from './styles.js';

import { menu } from './menu.js';
import { panel } from './panel.js';
import { pin } from './pin.js';
import { rows } from './rows.js';
import { installUpdate, markSeen, newVersion, shouldNotify } from '../update.js';

// Arayüz: videonun üstündeki düğme (pin) ve menüsü, yalnızca indirme sürerken görünen
// köşe düğmesi (dock) ve Tampermonkey menüsünden açılan küçük resimli panel.
/** @type {Record<string, any>} */
export const ui = {
  ...rows,
  ...menu,
  ...panel,
  ...pin,
  ready: false,
  menuAt: 0,
  pins: new Map(),
  waiting: new Set(),
  hoverEl: null,
  raf: 0,
  timer: 0,
  menuFor: null,
  view: 'main',
  dockOpen: null,
  panelFor: null,
  markEl: null,
  cards: new WeakMap(),
  changed() {
    if (this.ready && !this.timer)
      this.timer = setTimeout(() => {
        this.timer = 0;
        this.render();
      }, 150);
  },
  init() {
    if (this.ready || !document.documentElement) return;
    this.host = h('div', {});
    this.host.style.cssText = 'all:initial!important;position:static!important';
    const root = this.host.attachShadow({ mode: 'closed' });
    try {
      const s = new CSSStyleSheet();
      s.replaceSync(CSS);
      root.adoptedStyleSheets = [s];
    } catch {
      root.append(h('style', { textContent: CSS }));
    }
    this.dockGo = h(
      'button',
      {
        className: 'go',
        title: L('İndirmeler', 'Downloads'),
        'aria-label': L('İndirmeler', 'Downloads'),
        'aria-expanded': 'false',
        onclick: () => {
          this.dockOpen = this.dockOpen === 'tasks' ? null : 'tasks';
          this.highlight(null);
          this.render();
        },
      },
      icon('down'),
      h('span', {}),
    );
    this.dockMenu = h('div', { className: 'menu glass', hidden: true, tabIndex: -1 });
    this.dock = h('div', { className: 'dock', hidden: true }, this.dockMenu, h('div', { className: 'cap glass' }, this.dockGo));
    this.mark = h('div', { className: 'mark', hidden: true });
    // Canlı bölge baştan durmalı; sonradan eklenen bölgeyi ekran okuyucular duyurmaz.
    this.toasts = h('div', { className: 'toasts', role: 'status' });
    // Sayfanın dili ve yazım yönü (ör. Arapça) arayüze geçmesin.
    this.wrap = h('div', { className: 'r', lang: L('tr', 'en'), dir: 'ltr' }, this.mark, this.dock, this.toasts);
    root.append(this.wrap);
    this.root = root;
    // Sayfanın kısayolları menüde yazarken tetiklenmesin.
    for (const ev of ['keydown', 'keyup', 'keypress'])
      root.addEventListener(ev, (e) => {
        if (ev === 'keydown' && e.key === 'Escape') this.escape();
        e.stopPropagation();
      });
    document.documentElement.append(this.host);
    this.ready = true;
    this.offerUpdate();
    setInterval(() => {
      if (!this.host.isConnected) document.documentElement.append(this.host); // SPA'lar gövdeyi silebilir
      if (this.menuFor || this.dockOpen || tasks.some((t) => t.active)) this.render();
    }, 500);
  },
  /**
   * Oynatıcılar kısayollarını (boşluk, F, M) olay sayfaya inerken de yakalayabilir. Ad yazılırken tuşlar
   * sayfaya hiç ulaşmaz; kendi dinleyicilerimiz de çalışmayacağından Escape ve Enter burada işlenir.
   */
  guardTyping() {
    let held = ''; // basılıyken odağı kutudan ayıran tuşun bırakılışı da sayfaya gitmez
    for (const ev of ['keydown', 'keyup', 'keypress'])
      W.addEventListener(
        ev,
        (e) => {
          const box = this.ready && e.target === this.host && this.root.activeElement;
          const late = ev === 'keyup' && e.key === held;
          if (ev === 'keyup') held = '';
          if (!late && box?.type !== 'text') return;
          e.stopImmediatePropagation();
          if (ev === 'keydown') held = e.key;
          if (ev !== 'keydown' || e.isComposing) return;
          if (e.key === 'Escape') this.escape();
          // Ad bitti: odak ilk indirme satırına geçer, ikinci Enter indirir.
          if (e.key === 'Enter') {
            e.preventDefault();
            box.closest('.menu,.sub').querySelector('button.i')?.focus();
          }
        },
        true,
      );
  },
  /**
   * Menünün dışına tıklanınca kapatır. Tıklama her zaman görülmez: tarayıcının oynatma çubuğu onu sayfaya
   * bildirmez, çerçeve sınırının ötesindeki tıklama da buraya gelmez. O durumlarda odağın gitmesi izlenir;
   * menünün kendisi odaklanabildiğinden içindeki boşluğa tıklamak onu kapatmaz.
   */
  watchOutside() {
    W.addEventListener(
      'pointerdown',
      (e) => {
        if (this.ready && e.target !== this.host) this.closeMenus();
      },
      true,
    );
    W.addEventListener(
      'blur',
      (e) => {
        if (!this.ready || (e.target !== this.host && e.target !== W)) return;
        setTimeout(() => {
          const to = document.activeElement;
          // Üst sayfada başka pencereye geçmek ve menünün yeniden çizilmesi (odak gövdeye düşer) menüyü kapatmaz.
          if ((to && to !== this.host && to !== document.body) || (!IS_TOP && !document.hasFocus())) this.closeMenus();
        });
      },
      true,
    );
  },
  /** Açılır menüleri kapatır; panel, kullanıcı ✕ ile kapatana dek açık kalır. */
  closeMenus() {
    if (!this.menuFor && !this.panelFor && this.dockOpen !== 'tasks') return;
    this.menuFor = this.panelFor = null;
    if (this.dockOpen === 'tasks') this.dockOpen = null;
    this.render();
  },
  escape() {
    const back = this.dockOpen === 'tasks' ? this.dockGo : this.pins.get(this.menuFor)?.more;
    this.dockOpen = null;
    this.highlight(null);
    this.closeMenus();
    this.render();
    back?.focus({ preventScroll: true });
  },
  /** Yeni sürüm haberi: her sürüm için bir kez, kendiliğinden kaybolmaz. */
  offerUpdate() {
    if (this.notice || !IS_TOP || !shouldNotify()) return;
    const close = () => {
      this.notice.remove();
      this.notice = null;
    };
    const version = newVersion();
    markSeen();
    this.notice = h(
      'div',
      { className: 'toast notice glass' },
      h('span', {}, L(`Yeni sürüm var: ${version}`, `New version: ${version}`)),
      h(
        'button',
        {
          className: 'primary',
          onclick: () => {
            close();
            installUpdate();
          },
        },
        L('Güncelle', 'Update'),
      ),
      h('button', { onclick: close }, L('Sonra', 'Later')),
    );
    this.toasts.append(this.notice);
  },
  toast(msg) {
    this.init();
    const t = h('div', { className: 'toast glass' }, msg);
    this.toasts.append(t);
    setTimeout(() => t.remove(), Math.max(5000, msg.length * 80));
  },
  /** Ekranda zaten görünen bir sonucu yalnızca ekran okuyucuya duyurur. */
  say(msg) {
    if (!this.ready) return;
    const t = h('div', { className: 'sr' }, msg);
    this.toasts.append(t);
    setTimeout(() => t.remove(), 5000);
  },
  openPanel() {
    this.init();
    this.menuFor = null;
    this.dockOpen = 'panel';
    scanDom();
    scanLinks();
    this.render();
    // Sayfada o an görünen videonun kartını öne getir.
    const v = this.pageVideos().find((x) => {
      const r = visibleRect(x);
      return r.w > 60 && r.h > 60;
    });
    this.cards.get(v)?.scrollIntoView({ block: 'nearest' });
    (this.cards.get(v)?.go || this.top.lastChild).focus({ preventScroll: true }); // klavyeyle doğrudan kullanılabilsin
  },
  pageVideos,
  /** Videoyu (ya da içinde bulunduğu iframe'i) sayfada çerçeveler. */
  highlight(el, ms) {
    clearTimeout(this.markTimer);
    this.markEl = el;
    if (ms) this.markTimer = setTimeout(() => this.highlight(null), ms);
    this.track();
  },
  show(el) {
    el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    this.highlight(el, 2200);
  },

  /** Köşe etiketi: kayıtta süre ve boyut, indirmede yüzde (toplam bilinmiyorsa inen boyut) */
  paintTag(act, sized) {
    const live = act.filter((t) => t.live),
      stuck = !act.some((t) => t.status === 'run'),
      kind = !act.length || (stuck && !live.length) ? 'bad' : live.length ? 'rec' : 'down';
    let text;
    if (!act.length) text = L('İndirilemedi', 'Failed');
    else if (stuck) text = L('Duraklatıldı', 'Paused');
    else if (live.length) {
      const t = live.find((x) => x.status === 'run') || live[0];
      text = [fmtTime((Date.now() - t.started) / 1000), fmtSize(t.bytes)].filter(Boolean).join(' · ');
    } else if (sized.length) {
      const pct = Math.floor((sized.reduce((s, t) => s + t.done / t.total, 0) / sized.length) * 100);
      text = L(`%${pct}`, `${pct}%`);
    } else text = fmtSize(act.reduce((s, t) => s + t.bytes, 0)) || L('Hazırlanıyor', 'Preparing');
    if (act.length > 1) text += ` (${act.length})`;
    if (this.dockKind !== kind) {
      this.dockKind = kind;
      this.dockGo.firstChild.replaceWith(icon(kind));
    }
    this.dock.className = `dock ${kind}${kind === 'rec' && !stuck ? ' on' : ''}`;
    if (this.dockGo.lastChild.textContent !== text) {
      this.dockGo.lastChild.textContent = text;
      this.dockGo.setAttribute('aria-label', `${L('İndirmeler', 'Downloads')}: ${text}`);
    }
  },
  /** Köşe menüsü: süren indirmeler ya da eşleşmeyen bağlantılar */
  paintDock() {
    const list = tasks.filter((t) => t.active || t.status === 'err');
    if (this.dockOpen === 'tasks' && !list.length) this.dockOpen = null;
    const act = list.filter((t) => t.active),
      sized = act.filter((t) => t.total && !t.live);
    this.dock.hidden = !this.dockOpen && (!IS_TOP || !list.length);
    this.dock.lastChild.hidden = !IS_TOP || !list.length;
    if (this.dockOpen === 'panel') {
      this.dockMenu.setAttribute('role', 'dialog');
      this.dockMenu.setAttribute('aria-label', 'Video Downloader');
    } else for (const a of ['role', 'aria-label']) this.dockMenu.removeAttribute(a);
    this.dockGo.setAttribute('aria-expanded', String(this.dockOpen === 'tasks'));
    this.dockMenu.className = this.dockOpen === 'panel' ? 'menu panel glass' : 'menu glass';
    this.dockMenu.style.bottom = this.dock.lastChild.hidden ? '0' : '';
    this.paintTag(act, sized);
    this.dockMenu.hidden = !this.dockOpen;
    if (this.dockOpen === 'tasks') {
      this.fill(this.dockMenu, `t${list.map((t) => t.started + t.title)}`, () => list.map((t) => this.taskView(t)));
      list.forEach((t) => this.taskView(t));
    }
    if (this.dockOpen === 'panel') this.paintPanel(list);
  },
  render() {
    if (!this.ready) return;
    this.menuAt = 0;
    this.offerUpdate();
    this.paintDock();
    this.track();
  },
};
