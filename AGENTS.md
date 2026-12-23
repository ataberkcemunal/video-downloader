# Geliştirme notları

- Tek dosya, derleme yok, çalışma zamanı bağımlılığı yok: `src/video-yakalayici.user.js`. Kullanıcı dosyayı doğrudan yapıştırır.
- Akış: kancalar → `addItem` → `resolveItem` → `launch` → `downloadStreams` / `downloadDirect` / `downloadCapture` → `Mp4Writer` → sink.
- Ayrıştırıcılar (`Mp4Demuxer`, `TsDemuxer`, `WebmDemuxer`, `AacDemuxer`) ortak biçim döndürür: `{ data, runs: [{ info, samples }] }`.
- `innerHTML` ve `<style>` kullanma: Trusted Types / CSP uygulayan siteler bozulur.
- Sayfa kancaları hata fırlatmamalı; özgün çağrının sonucu aynen dönmeli.
- DRM aşma eklenmez; algılanınca `DrmError`.
- `viaGM` farklı sitelere çerez göndermez (`anonymous`); kötü niyetli sayfanın oturumlu veri çektirmesini önler. Kaldırma.
- `/*@@TEST@@*/` işareti yalnızca testte iç nesneleri açar; betikte sayfaya hiçbir şey sızdırma.
- Kontrol: `npm test`. Çıktılar ffprobe/ffmpeg ile kare sayısı, süre ve ses/görüntü senkronu açısından doğrulanır.
- Yayın: Tampermonkey `main` dalındaki dosyayı izler ve yalnızca `@version` artınca günceller. Kullanıcıya ulaşacak her değişiklikte `@version` ile `package.json` sürümünü birlikte artır. `@name`, `@namespace` ve dosya yolunu değiştirme; kurulu betikler güncellenemez hâle gelir.
- `main` dalına push doğrudan kullanıcılara dağıtımdır; `npm test` geçmeden ve kullanıcı istemeden yapma.
