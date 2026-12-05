// Алиасы: ручные замены в распознанном тексте («шторм» -> «phpstorm»).
// Хранятся в aliases.json в папке настроек: [{ "from": "шторм", "to": "phpstorm" }, ...].
// Сравнение без учёта регистра и только целыми словами; «from» может быть фразой из нескольких слов.
const fs = require('fs');

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Чистит список: пустые и повторы (по «from») убираем, последний повтор выигрывает.
function clean(list) {
  const map = new Map();
  for (const a of Array.isArray(list) ? list : []) {
    const from = norm(a && a.from);
    const to = String((a && a.to) || '').replace(/\s+/g, ' ').trim();
    if (from && to) map.set(from, { from, to });
  }
  return [...map.values()];
}

function load(file) {
  try { return clean(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (_) { return []; }
}

function save(file, list) {
  const data = clean(list);
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  return data;
}

// Одна регулярка на все алиасы, длинные фразы первыми — замены не цепляются друг за друга.
function apply(text, list) {
  const items = clean(list);
  if (!items.length || !text) return { text, changed: false };
  const byFrom = new Map(items.map((a) => [a.from, a.to]));
  const alts = items
    .map((a) => a.from)
    .sort((x, y) => y.length - x.length)
    .map((f) => escape(f).replace(/е/g, '[её]').replace(/ /g, '\\s+'));
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alts.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  const out = text.replace(re, (m) => byFrom.get(norm(m)) ?? m);
  return { text: out, changed: out !== text };
}

module.exports = { load, save, apply, clean };
