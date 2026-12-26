import { W, nativeCreateURL } from './env.js';
import { sleep } from './util.js';

let worker = null,
  seq = 0;
const waiting = new Map();
function start() {
  const url = nativeCreateURL(new Blob(['onmessage=(e)=>setTimeout(()=>postMessage(e.data[0]),e.data[1])'], { type: 'text/javascript' }));
  let src = url;
  if (W.trustedTypes)
    src = W.trustedTypes.createPolicy(`vy-${Math.random().toString(36).slice(2)}`, { createScriptURL: (s) => s }).createScriptURL(url);
  const w = new W.Worker(src);
  w.onmessage = (e) => {
    waiting.get(e.data)?.();
    waiting.delete(e.data);
  };
  w.onerror = (e) => e.preventDefault();
  return w;
}
/**
 * Arka plan sekmesinde de zamanında uyanan bekleme. Chrome gizli sekmede sayfa zamanlayıcılarını dakikada
 * bire kadar yavaşlatır, işçininkileri yavaşlatmaz. İşçiye izin vermeyen sitelerde sıradan bekleme geçerlidir.
 */
export function steadySleep(ms) {
  const id = ++seq;
  const tick = new Promise((r) => {
    try {
      worker ??= start();
      waiting.set(id, () => r(undefined));
      worker.postMessage([id, ms]);
    } catch {
      worker ??= { postMessage() {} }; // her turda yeniden deneme
    }
  });
  return Promise.race([tick, sleep(ms)]).finally(() => waiting.delete(id));
}
