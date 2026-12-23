# Video Yakalayıcı

Tampermonkey için IDM benzeri video yakalama ve indirme betiği. Sayfadaki videoyu bulur, parçalarını paralel indirir, ayrı gelen ses ve görüntüyü tarayıcı içinde tek dosyada birleştirir. Harici kütüphane ya da program gerektirmez.

## Kurulum

1. Tampermonkey'i kur. Chrome'da `chrome://extensions` → Tampermonkey → **Ayrıntılar** bölümünde **Kullanıcı komut dosyalarına izin ver** seçeneğini aç (eski sürümlerde sağ üstteki **Geliştirici modu**).
2. [Betiği aç](https://raw.githubusercontent.com/ataberkcemunal/video-downloader/main/src/video-yakalayici.user.js) ve Tampermonkey ekranında **Yükle**'ye bas.
3. Açık video sekmelerini yenile.
4. İlk indirmede Tampermonkey başka bir alan adına erişim izni sorabilir; video sunucuları sayfadan farklı adreste olduğu için gereklidir.

Güncellemeler otomatik gelir. Hemen almak için Tampermonkey menüsünden **Betik güncellemelerini denetle**'yi kullan.

## Kullanım

- Farenle videonun üstüne gel, indirme simgesine bas: o video en yüksek kalitede iner. Halka ilerlemeyi gösterir; canlı kayıtta yeniden basınca kayıt biter.
- Simgenin yanındaki okla o videonun kaliteleri açılır; birine basınca iner. İndirme sürerken aynı menüde hız, **Duraklat** ve **İptal** bulunur.
- **Kayıt yerini sor**: yer seçtirir ve doğrudan diske yazar; 1–2 GB üstü videolarda aç.
- **Diğer**: bağlantıyı veya yt-dlp komutunu kopyalama, oynatıcı akışından indirme, ayarlar.
- Sağ alttaki düğme yalnızca indirme sürerken veya hata olduğunda görünür.
- Tüm videoları bir arada görmek için Tampermonkey menüsünden **Video panelini aç**. Her satırda videonun o anki karesi ve süresi vardır; üstüne gelince sayfadaki video çerçevelenir, resme basınca sayfa oraya kayar. Bir videoyla eşleşmeyen bağlantılar en alttadır.
- Benzer birkaç video varsa ve bağlantı kesin eşleşmiyorsa betik tahmin etmez; videoyu oynatıcının kendi akışından, o an oynayan kalitede alır.

## Desteklenenler

| Tür | Durum |
|---|---|
| MP4, WebM, MOV, MKV… doğrudan dosya | Paralel parçalı indirme, özgün biçim |
| HLS (m3u8): TS, fMP4, AES-128, ayrı ses, canlı | MP4 |
| DASH (mpd): MP4 ve WebM, tek dosya veya parçalı | MP4 |
| MSE / `blob:` oynatıcılar | MP4 |
| WebRTC ve diğerleri | Gerçek zamanlı kayıt |
| TS içinde HEVC, AC-3, MP3 | Dönüştürülmeden `.ts` |
| DRM (Widevine, PlayReady, FairPlay) | **Desteklenmez**, bilerek |

## Sınırlar

- VP9/AV1/Opus içeren MP4'ler VLC ve Chrome'da açılır, QuickTime'da açılmayabilir.
- Oynatıcısı Web Worker içinde çalışan sitelerde akış yakalanamaz; gerçek zamanlı kayıt önerilir.
- AES-128 akışlar yalnızca HTTPS sayfalarda çözülür. Canlı DASH yalnızca oynatıcı akışı üzerinden kaydedilir.
- iframe'de bulunan video adresleri üst sayfanın paneline `postMessage` ile iletilir; üst sayfa bu adresleri görebilir.
- Yalnızca indirme hakkın olan içerikte kullan.

## Geliştirme

`npm install && npm test` (Node 20+, ffmpeg ve Google Chrome gerekir). Tek test: `node tests/run.mjs hls-aes`.
