import { L } from './env.js';
import { BlobSink } from './sinks.js';
import { tasks } from './tasks.js';
import { view } from './view.js';

/**
 * Canlı kayıt sürerken sayfa kapanırsa o ana kadarki bölümün indirilmesini sağlar. `save` kapanış olayı
 * içinde çalışır, bu yüzden eşzamanlı olmalıdır; diske yazılan kayıt bu biçimde tamamlanamaz.
 */
export function armRescue(task, sink, save) {
  if (sink instanceof BlobSink) task.rescue = save;
  else
    view.toast(
      L(
        'Kayıt doğrudan diske yazılıyor. Sayfayı kapatmadan önce “Bitir ve kaydet”i seç, yoksa kayıt kaybolur.',
        'Recording straight to disk. Choose “Finish and save” before you close the page, or the recording will be lost.',
      ),
    );
}
export function rescueAll() {
  let saved = false;
  for (const t of tasks)
    if (t.active && t.rescue)
      try {
        t.rescue();
        saved = true;
      } catch (e) {
        console.warn('[Video Downloader]', e);
      }
  // Kullanıcı sayfada kalmayı seçerse çalışır.
  if (saved)
    setTimeout(
      () => view.toast(L('O ana kadarki bölüm indirildi; kayıt sürüyor.', 'The part recorded so far was downloaded. Recording continues.')),
      500,
    );
}
