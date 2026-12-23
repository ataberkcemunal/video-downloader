import { L } from './env.js';
import { request, route } from './net.js';
import { AbortedError, HttpError, originOf, sleep } from './util.js';
import { view } from './view.js';
import { settings } from '../settings.js';

export const tasks = [];
export class Task {
  constructor(title) {
    Object.assign(this, { title, status: 'run', done: 0, total: 0, bytes: 0, note: '', warn: '', log: [], started: Date.now(), ac: new AbortController(), stopped: false, waiters: [] });
    this.stopP = new Promise((r) => { this.stopR = r; });
    tasks.unshift(this);
    view.changed();
  }
  get signal() { return this.ac.signal; }
  get active() { return this.status === 'run' || this.status === 'pause'; }
  pause(note = '') { if (this.status === 'run') { this.status = 'pause'; this.note = note; } view.changed(); }
  resume() { if (this.status === 'pause') { this.status = 'run'; this.note = ''; } this.waiters.splice(0).forEach((f) => f()); view.changed(); }
  cancel() { this.status = 'cancel'; this.ac.abort(); this.stopR(); this.resume(); }
  /** Erken bitir: o ana kadar ineni dosyaya yaz. */
  finishEarly() { this.stopped = true; this.stopR(); this.resume(); }
  async gate() { while (this.status === 'pause') await new Promise((r) => this.waiters.push(r)); if (this.signal.aborted) throw new AbortedError(); }
  addBytes(n) { this.bytes += n; const t = Date.now(); this.log.push([t, n]); while (this.log.length && t - this.log[0][0] > 4000) this.log.shift(); }
  get speed() { const t = Date.now(); const a = this.log.filter((x) => t - x[0] < 4000); return a.length ? a.reduce((s, x) => s + x[1], 0) / Math.max(1, Math.min(4, (t - this.started) / 1000)) : 0; }
  /** Yeniden denemeli istek; ısrarla başarısızsa görevi duraklatır, "Devam" ile kaldığı yerden sürer. */
  async get(url, o = {}) {
    for (let i = 0; ; i++) {
      await this.gate();
      let got = 0;
      try {
        const r = await request(url, { ...o, signal: this.signal, onBytes: (n) => { got += n; this.addBytes(n); } });
        if (o.range && r.status === 206 && o.exact && r.data.length !== o.range[1] - o.range[0] + 1) throw new HttpError(0);
        if (o.range && r.status === 200) { if (r.data.length < o.range[1]) throw new HttpError(0); r.data = r.data.subarray(o.range[0], o.range[1] + 1); }
        return r.data;
      } catch (e) {
        this.bytes -= got;
        if (!(e instanceof HttpError)) throw e;
        if (e.status === 403 || e.status === 401) delete route[originOf(url)];
        if (o.optional && (e.status === 404 || e.status === 410)) return null;
        if (i < 4) { await sleep(400 * 2 ** i); continue; }
        this.pause(L(`${e.message}. “Devam” ile yeniden dene.`, `${e.message}. Choose “Resume” to try again.`));
        i = -1;
      }
    }
  }
}

/** İşleri n paralel yürütür, sonuçları sırayla tüketir. */
export async function pool(task, gen, work, consume) {
  const q = [];
  let active = 0, ended = false, genErr = null, waiters = [];
  const notify = () => { const w = waiters; waiters = []; w.forEach((f) => f()); };
  const changed = () => Promise.race([new Promise((r) => waiters.push(r)), task.stopP]);
  const n = Math.max(1, settings.threads);
  (async () => {
    for await (const job of gen) {
      while ((active >= n || q.length >= n * 3) && !task.stopped && !task.signal.aborted) await changed();
      if (task.stopped || task.signal.aborted) break;
      active++;
      const slot = { job };
      slot.p = work(job).then((v) => { slot.v = v; }, (e) => { slot.e = e; }).finally(() => { slot.ok = true; active--; notify(); });
      q.push(slot);
      notify();
    }
  })().catch((e) => { genErr = e; }).finally(() => { ended = true; notify(); });
  for (;;) {
    if (task.signal.aborted) throw new AbortedError();
    if (q.length) {
      const s = q[0];
      if (!s.ok) await Promise.race([s.p, task.stopP]);
      if (task.signal.aborted) throw new AbortedError();
      if (!s.ok) return;
      if (s.e) throw s.e;
      await consume(s.job, s.v);
      q.shift();
      notify();
    } else if (genErr) throw genErr;
    else if (ended || task.stopped) return;
    else await changed();
  }
}
