import { L, W } from './env.js';
import { STALL, route, unstuck } from './net.js';
import { AbortedError, HttpError, originOf, sleep } from './util.js';
import { view } from './view.js';
import { settings } from '../settings.js';

/** @type {Task[]} */
export const tasks = [];
/** Kendiliğinden yeniden deneme süreleri (ms); dolunca görev duraklar. */
export const PATIENCE = { quick: 400, passing: 10 * 60e3, denied: 60e3, side: 60e3 };
export class Task {
  /** @type {'run'|'pause'|'done'|'err'|'cancel'} */
  status = 'run';
  done = 0;
  total = 0;
  bytes = 0;
  /** İndirilecek dosyanın bilinen boyutu */
  size = 0;
  note = '';
  warn = '';
  /** Canlı yayın ya da gerçek zamanlı kayıt: bitişine kullanıcı karar verir. */
  live = false;
  stopped = false;
  /** Videoya eşlik eden dosya: ağ hatasında kullanıcıyı beklemez, başarısız sayılır. */
  side = false;
  /** Kullanıcı bitirmeden yayın kesildi; kayıt kendiliğinden tamamlandı. */
  cut = false;
  started = Date.now();
  endedAt = 0;
  ac = new AbortController();
  /** @type {[number, number][]} Hız hesabı için son saniyelerin [an, bayt] kaydı */
  log = [];
  /** @type {(() => void)[]} */
  waiters = [];
  /** @type {WeakRef<HTMLVideoElement> | null} Görevin ait olduğu video */
  el = null;
  /** @type {(() => Promise<any>) | null} */
  retry = null;
  /** @type {Map<string, Promise<CryptoKey>> | null} AES anahtarları */
  keys = null;
  /** @type {(() => void) | null} Sayfa kapanırken kaydı indirir */
  rescue = null;
  /** @type {HTMLElement | null} Arayüzdeki satırı */
  box = null;
  /** Sunucu isteği sınırlarsa azaltılan paralel istek sayısı */
  slots = Infinity;
  slowedAt = 0;
  /** Bu ana dek yeni istek gönderilmez */
  coolUntil = 0;
  /** Görevi kullanıcı değil, ağ hatası duraklattı */
  byError = false;
  waitNote = '';
  /** @type {(() => Promise<Map<string, string> | null>) | null} Süresi dolan adreslerin yenilerini siteden alır */
  renew = null;
  /** Özgün adres → yenilenmiş adres */
  moved = new Map();
  /** @type {Promise<any> | null} */
  renewing = null;
  renewedAt = 0;
  stopR = () => {};
  /** @param {string} title @param {boolean} listed Arayüzde satırı olsun mu? */
  constructor(title, listed = true) {
    this.title = title;
    /** @type {Promise<any>} */
    this.stopP = new Promise((r) => {
      this.stopR = () => r(undefined);
    });
    if (listed) tasks.unshift(this);
    view.changed();
  }
  get signal() {
    return this.ac.signal;
  }
  get active() {
    return this.status === 'run' || this.status === 'pause';
  }
  pause(note = '') {
    if (this.status === 'run') {
      this.status = 'pause';
      this.note = note;
    }
    view.changed();
  }
  resume() {
    this.byError = false;
    if (this.status === 'pause') {
      this.status = 'run';
      this.note = '';
    }
    this.waiters.splice(0).forEach((f) => f());
    view.changed();
  }
  cancel() {
    if (!this.active) return;
    this.status = 'cancel';
    this.ac.abort();
    this.stopR();
    this.resume();
  }
  /** Erken bitir: o ana kadar ineni dosyaya yaz. */
  finishEarly() {
    this.stopped = true;
    this.stopR();
    this.resume();
  }
  async gate() {
    while (this.status === 'pause') await new Promise((r) => this.waiters.push(() => r(undefined)));
    if (this.signal.aborted) throw new AbortedError();
  }
  addBytes(n) {
    this.bytes += n;
    const t = Date.now();
    this.log.push([t, n]);
    while (this.log.length && t - this.log[0][0] > 4000) this.log.shift();
  }
  get speed() {
    const t = Date.now();
    const a = this.log.filter((x) => t - x[0] < 4000);
    return a.length ? a.reduce((s, x) => s + x[1], 0) / Math.max(1, Math.min(4, (t - this.started) / 1000)) : 0;
  }
  /** Bekler; "Devam", "Bitir", iptal ya da bağlantının geri gelmesi beklemeyi keser. */
  nap(ms) {
    return Promise.race([sleep(ms), this.stopP, new Promise((r) => this.waiters.push(() => r(undefined)))]);
  }
  /** Sunucu "çok istek" dediğinde paralel isteği yarılar. Aynı anda düşen istekler bir kez sayılır. */
  slowDown(wait) {
    const now = Date.now();
    this.coolUntil = Math.max(this.coolUntil, now + wait);
    if (now - this.slowedAt < 3000) return;
    this.slowedAt = now;
    this.slots = Math.max(1, Math.floor(Math.min(this.slots, settings.threads) / 2));
  }
  /** Reddedilen adresin yenisini arar; `used` artık geçerli değilse true. Aynı anda düşen parçalar tek yenilemeyi bekler. */
  async refresh(url, used) {
    const changed = () => (this.moved.get(url) || url) !== used;
    if (changed()) return true;
    if (!this.renew) return false;
    if (!this.renewing) {
      if (Date.now() - this.renewedAt < 5000) return false;
      this.renewing = this.renew()
        .then((m) => m?.forEach((to, from) => this.moved.set(from, to)))
        .catch(() => {})
        .finally(() => {
          this.renewing = null;
          this.renewedAt = Date.now();
        });
    }
    await Promise.race([this.renewing, this.stopP]);
    return changed();
  }
  /**
   * Yeniden denemeli istek. Geçici hatada dakikalarca kendiliğinden dener; düzelmezse
   * görevi duraklatır, "Devam" ile kaldığı yerden sürer.
   */
  async get(url, o = {}) {
    let since = 0;
    for (let i = 0; ; i++) {
      await this.gate();
      while (this.coolUntil > Date.now() && !this.stopped) {
        await this.nap(this.coolUntil - Date.now());
        await this.gate();
      }
      let got = 0;
      const used = this.moved.get(url) || url;
      try {
        const opts = {
          ...o,
          signal: this.signal,
          onBytes: (n) => {
            got += n;
            this.addBytes(n);
          },
        };
        const r = await unstuck(used, opts, STALL.ms * 2 ** Math.min(i, 2)); // yavaş sunucuya her denemede daha çok süre
        if (o.range && r.status === 206 && o.exact && r.data.length !== o.range[1] - o.range[0] + 1) throw new HttpError(0);
        if (o.range && r.status === 200) {
          if (r.data.length <= o.range[1]) throw new HttpError(0);
          r.data = r.data.subarray(o.range[0], o.range[1] + 1);
        }
        if (this.waitNote && this.note === this.waitNote) this.note = '';
        this.waitNote = '';
        return r.data;
      } catch (e) {
        this.bytes -= got;
        if (!(e instanceof HttpError)) throw e;
        const denied = e.status === 403 || e.status === 401;
        if (denied) delete route[originOf(used)];
        if (o.optional && (e.status === 404 || e.status === 410)) return null;
        if (this.stopped || this.signal.aborted) throw new AbortedError();
        if (i && (denied || e.status === 404 || e.status === 410) && (await this.refresh(url, used))) continue;
        if (this.stopped || this.signal.aborted) throw new AbortedError();
        if (e.status === 429 || e.status === 503) this.slowDown(e.wait);
        const now = Date.now();
        since ||= now;
        const patience = Math.min(e.passing ? PATIENCE.passing : denied ? PATIENCE.denied : 0, this.side ? PATIENCE.side : Infinity);
        if (i < 4) {
          await this.nap(Math.max(e.wait, PATIENCE.quick * 2 ** i));
          continue;
        }
        if (now - since < patience) {
          this.waitNote = L(`${e.message}. Kendiliğinden yeniden deneniyor…`, `${e.message}. Retrying automatically…`);
          if (this.status === 'run') this.note = this.waitNote;
          view.changed();
          await this.nap(Math.max(e.wait, Math.min(30000, PATIENCE.quick * 2 ** i)));
          continue;
        }
        if (this.side) throw e;
        this.pause(L(`${e.message}. “Devam” ile yeniden dene.`, `${e.message}. Choose “Resume” to try again.`));
        this.byError = this.status === 'pause' && e.passing;
        i = -1;
        since = 0;
      }
    }
  }
}
/** Bağlantı geri gelince bekleyen ve ağ hatasıyla duraklamış indirmeler hemen sürer. */
W.addEventListener?.('online', () => {
  for (const t of tasks) if (t.status === 'run' || t.byError) t.resume();
});

/** İşleri n paralel yürütür, sonuçları sırayla tüketir. */
export async function pool(task, gen, work, consume) {
  const q = [];
  let active = 0,
    ended = false,
    over = false,
    genErr = null,
    waiters = [];
  const notify = () => {
    const w = waiters;
    waiters = [];
    w.forEach((f) => f());
  };
  const halted = () => over || task.stopped || task.signal.aborted;
  const changed = () => Promise.race([new Promise((r) => waiters.push(r)), task.stopP]);
  const limit = () => Math.max(1, Math.min(settings.threads, task.slots));
  (async () => {
    for await (const job of gen) {
      while ((active >= limit() || q.length >= limit() * 3) && !halted()) await changed();
      if (halted()) break;
      active++;
      const slot = { job };
      slot.p = work(job)
        .then(
          (v) => {
            slot.v = v;
          },
          (e) => {
            slot.e = e;
          },
        )
        .finally(() => {
          slot.ok = true;
          active--;
          notify();
        });
      q.push(slot);
      notify();
    }
  })()
    .catch((e) => {
      genErr = e;
    })
    .finally(() => {
      ended = true;
      notify();
    });
  try {
    for (;;) {
      if (task.signal.aborted) throw new AbortedError();
      if (q.length) {
        const s = q[0];
        if (!s.ok) await Promise.race([s.p, task.stopP]);
        if (task.signal.aborted) throw new AbortedError();
        if (!s.ok) return;
        // Kullanıcı bitirdiyse sıradaki parçanın hatası, ineni kaydetmeye engel değildir.
        if (s.e && task.stopped) return;
        if (s.e) throw s.e;
        await consume(s.job, s.v);
        q.shift();
        notify();
      } else if (genErr) throw genErr;
      else if (ended || task.stopped) return;
      else await changed();
    }
  } finally {
    over = true;
    notify();
  }
}
