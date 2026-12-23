# Devir notu

Güncelleme: 2026-12-24

- **Durum:** İlk sürüm tamam; `npm test` geçiyor (Chrome + GM_* taklitleri).
- **Karar:** Arayüz video üstü düğme + mini menü; küçük resimli kompakt panel yalnızca Tampermonkey menüsünden açılır (eski büyük panel çok yer kaplıyordu).
- **Karar:** Tek tıkta video–manifest eşleşmesi süre ve en-boy oranıyla yapılır (`streamItem`); belirsizse MSE yakalamasına düşülür, tahmin edilmez.
- **Karar:** mux.js/ffmpeg.wasm yerine kendi birleştiricimiz; CDN bağımlılığı ve CSP sorunu yok.
- **Doğrulanan gerçek akışlar:** Mux HLS, Akamai DASH, Apple fMP4 HLS. YouTube ve Vimeo'da yalnızca yakalama görüldü, indirme denenmedi.
- **Doğrulanmayan:** Gerçek Tampermonkey içinde çalışma, Firefox/Safari, gerçek kayıt penceresi (OPFS ile sınandı).
- **Olası sonraki adımlar:** TS içinde HEVC/AC-3 dönüştürme, altyazı indirme, worker içi MSE.
