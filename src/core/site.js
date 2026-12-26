// Tarayıcıda Public Suffix List'e erişilemez; çerez kararını veren bu kural bilerek temkinlidir.
const SECOND_LEVEL = /^(ac|bel|biz|co|com|dr|edu|gen|gob|gouv|gov|go|info|k12|ltd|me|mil|name|ne|net|nhs|nom|or|org|plc|pol|sch|web)$/;
/** Alt alanları farklı kişilere ait barındırma hizmetleri */
const SHARED_HOSTS =
  /(?:^|\.)(github\.io|gitlab\.io|pages\.dev|workers\.dev|r2\.dev|vercel\.app|netlify\.app|web\.app|firebaseapp\.com|herokuapp\.com|blogspot\.com|wordpress\.com|cloudfront\.net|amazonaws\.com|azurewebsites\.net|windows\.net|appspot\.com|fly\.dev|onrender\.com|b-cdn\.net|glitch\.me|repl\.co|surge\.sh|ngrok\.io)$/;
/** `localhost.` ile `localhost` aynı adrestir; sondaki nokta kuralları atlatamasın. */
const bare = (host) => host.replace(/\.$/, '');
const isIp = (host) => host.includes(':') || /^\d+(\.\d+){3}$/.test(host);

/** Kayıtlı alan adı: `cdn.site.com.tr` → `site.com.tr`. IP adresleri ve ortak barındırmalar bölünmez. */
export function siteOf(name) {
  const host = bare(name);
  if (isIp(host) || SHARED_HOSTS.test(host)) return host;
  const parts = host.split('.');
  const n = parts.length > 2 && parts.at(-1).length === 2 && SECOND_LEVEL.test(parts.at(-2)) ? 3 : 2;
  return parts.slice(-n).join('.');
}
export const sameSite = (a, b) => siteOf(a) === siteOf(b);

/** Modem, NAS, localhost gibi yalnızca kullanıcının ağından erişilen adresler */
export function isPrivateHost(host) {
  const h = bare(host).replace(/^\[|\]$/g, '');
  if (h === 'localhost' || /\.(localhost|local|internal|lan|home|home\.arpa)$/.test(h)) return true;
  if (h.includes(':')) return h === '::' || h === '::1' || /^(f[cd]|fe[89ab])/i.test(h) || /^::ffff:/i.test(h);
  if (!isIp(h)) return !h.includes('.');
  const [a, b] = h.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}
