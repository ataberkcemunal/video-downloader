/**
 * Çekirdek modüller arayüzü tanımaz; değişikliği buradan bildirir.
 * Gerçek işlevleri açılışta `main.js` bağlar.
 */
export const view = { changed() {}, toast(_message) {}, say(_message) {}, forget(_key) {} };
