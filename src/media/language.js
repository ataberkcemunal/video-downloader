// Altyazının dilini metninden tanır: önce yazı sistemi, Latin harflilerde sık geçen sözcükler.

/** @type {[string, RegExp][]} */
const SCRIPTS = [
  ['ja', /[\u3040-\u30ff]/g],
  ['ko', /[\uac00-\ud7af]/g],
  ['zh', /[\u4e00-\u9fff]/g],
  ['th', /[\u0e00-\u0e7f]/g],
  ['he', /[\u0590-\u05ff]/g],
  ['el', /[\u0370-\u03ff]/g],
  ['hi', /[\u0900-\u097f]/g],
  ['ar', /[\u0600-\u06ff]/g],
  ['ru', /[\u0400-\u04ff]/g],
];
const WORDS = Object.entries({
  tr: 'bir bu ve ne için ben sen değil çok ama var yok mi mı evet hayır beni seni bana sana gibi daha şey o da de',
  en: 'the you and to of it that is what this have not are your we for with was be do my no me',
  de: 'ich sie das ist du nicht die und es der wir was zu ein er in mir mit ja den wie auf',
  fr: "je vous de est pas le la les et un que tu il ce une qui nous dans c'est pour des mais",
  es: 'que de no la el es y en lo un por qué me una te los se con para mi está',
  pt: 'que não de um é para eu se me uma está com do por você ele bem isso mas os',
  it: 'che non di è la il un per sono mi ho si ma cosa lo una ti con ha come',
  nl: 'ik je het de is dat een niet en van wat we in ze hij op te zijn er maar',
  pl: 'nie to się w na że jest i do co z jak tak mnie ale ja za czy',
  sv: 'jag det är du inte att en och har vi på i för som han vad den med',
  da: 'jeg det er du ikke at en og har vi på til den der hvad af mig',
  no: 'jeg det er du ikke å en og har vi på til som hva av meg deg',
  fi: 'on ei se ja hän että mitä minä en sinä olen ole mutta oli kun nyt',
  cs: 'je to se na že jsem ne co jak si ale tak já jsi v by jsme',
  hu: 'a az nem hogy és egy van ez is de meg mi csak igen én mit',
  ro: 'nu să și o de la în ce este că a un pe am mai cu',
  id: 'yang aku tidak kau ini itu dan kita apa di akan ada untuk dia saya',
  vi: 'không tôi là anh có một và của cô em đi cho ta người gì',
}).map(([code, list]) => /** @type {[string, Set<string>]} */ ([code, new Set(list.split(' '))]));

/** Emin olunamazsa boş döner: yanlış dil yazmaktansa dosya adı gösterilir. */
export function detectLanguage(text) {
  const s = text.replace(/<[^>]+>/g, ' ').slice(0, 40000),
    letters = (s.match(/\p{L}/gu) || []).length;
  if (letters < 20) return '';
  const count = (re) => (s.match(re) || []).length;
  // Japonca Çince karakter de kullanır; kana oranı düşük olsa da ayırt edicidir.
  if (count(SCRIPTS[0][1]) > letters * 0.1) return 'ja';
  const script = SCRIPTS.find(([, re]) => count(re) > letters * 0.5)?.[0];
  if (script === 'ar') return count(/[پچژگ]/g) > letters * 0.01 ? 'fa' : 'ar';
  if (script === 'ru') return count(/[іїє]/gi) > letters * 0.01 ? 'uk' : count(/[ыэ]/gi) ? 'ru' : 'bg';
  if (script) return script;
  const words = s.toLowerCase().match(/[\p{L}']+/gu) || [];
  const [a, b] = WORDS.map(([code, set]) => ({ code, n: words.filter((w) => set.has(w)).length })).sort((x, y) => y.n - x.n);
  return a.n >= 5 && a.n > words.length * 0.08 && a.n > b.n * 1.15 ? a.code : '';
}
