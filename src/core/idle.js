import { steadySleep } from './timer.js';

/** Yeni veri gelmeden bu kadar beklenir (ms); sonra yayın bitmiş sayılır. */
export const IDLE = { shown: 30000, hidden: 180000, paused: 300000 };
/** Gizli sekmede oynatıcı yavaşlar, duraklatılmış videoda yükleme durur: ikisinde daha uzun beklenir. */
export const idleLimit = (v) => (v?.paused ? IDLE.paused : document.hidden ? IDLE.hidden : IDLE.shown);
/** `mark()` değeri sınır süresince değişmezse `onIdle` çağrılır; duraklatılan görevde süre işlemez. */
export async function watchIdle(task, mark, onIdle, v) {
  let last = mark(),
    at = Date.now();
  while (task.active && !task.stopped) {
    await Promise.race([steadySleep(Math.min(2000, IDLE.shown / 4)), task.stopP]);
    const now = mark();
    if (now !== last || task.status === 'pause') {
      last = now;
      at = Date.now();
    } else if (task.active && !task.stopped && Date.now() - at > idleLimit(v)) {
      task.cut = true;
      onIdle();
      return;
    }
  }
}
