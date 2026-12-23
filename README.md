# Video Yakalayıcı

Tampermonkey için IDM benzeri video yakalama ve indirme betiği. Sayfadaki videoyu bulur, parçalarını paralel indirir, ayrı gelen ses ve görüntüyü tarayıcı içinde tek dosyada birleştirir. Harici kütüphane ya da program gerektirmez.

## Kurulum

1. Tampermonkey'i kur. Chrome'da `chrome://extensions` → Tampermonkey → **Ayrıntılar** bölümünde **Kullanıcı komut dosyalarına izin ver** seçeneğini aç (eski sürümlerde sağ üstteki **Geliştirici modu**).
2. Tampermonkey → **Yeni betik ekle**; içeriği silip `src/video-yakalayici.user.js` dosyasını yapıştır ve kaydet (⌘S / Ctrl+S).
3. Açık video sekmelerini yenile.
4. İlk indirmede Tampermonkey başka bir alan adına erişim izni sorabilir; video sunucuları sayfadan farklı adreste olduğu için gereklidir.

## Kullanım

- Farenle videonun üstüne gel ve sağ üstteki düğmeye bas: o video en yüksek kalitede, panel açılmadan iner. Halka ilerlemeyi gösterir; indirirken basarsan panel açılır, canlı kayıtta kayıt biter.
- Kalite seçmek için sağ alttaki düğmeyle (rozet video sayısıdır) veya Tampermonkey menüsünden paneli aç. Karttaki küçük resim hangi video olduğunu gösterir; kartın üstüne gelince sayfadaki video çerçevelenir, resme tıklayınca sayfa oraya kayar.
- Sayfada benzer birkaç video varsa ve bağlantı kesin eşleşmiyorsa betik tahmin etmez; videoyu oynatıcının kendi akışından, o an oynayan kalitede alır.
- **İndir**: İndirilenler klasörüne kaydeder. **Farklı kaydet…**: yer seçtirir ve doğrudan diske yazar; 1–2 GB üstü videolarda bunu kullan.
- **Tümünü yakala ve indir** (Oynatıcı akışı): adresi gizleyen sitelerde videoyu hızla sonuna kadar yükletip kaydeder. Kaliteyi önce oynatıcıdan sabitle; o an oynayan kalite kaydedilir.
- Canlı yayında **Kaydı başlat**, sonra **Bitir ve kaydet**.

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
