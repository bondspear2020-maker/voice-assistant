// Чёрный список отправителей для уведомлений о почте: такие письма не озвучиваются и не попадают в сводку при запуске.
// Письма из ящика не удаляются и остаются доступными для «прочитай письмо…».
// Запись: адрес (spam@site.com), домен (@site.com или site.com) или часть имени отправителя («Rozetka»).
const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

function clean(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .map((x) => String(x || '').trim().replace(/^mailto:/i, ''))
    .filter((x) => x.length >= 2 && !seen.has(norm(x)) && seen.add(norm(x)));
}

// Адреса из строки «Имя <a@b.c>, ...»
const addresses = (from) => (String(from || '').match(/[^\s<>,"']+@[^\s<>,"']+/g) || []).map((a) => a.toLowerCase());

function matches(entry, from) {
  const e = norm(entry);
  const f = norm(from);
  if (!e || !f) return false;
  const addrs = addresses(from);
  if (e.includes('@') && !e.startsWith('@')) return addrs.includes(e); // точный адрес
  const dom = e.replace(/^@/, '');
  if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(dom)) return addrs.some((a) => a.endsWith('@' + dom) || a.endsWith('.' + dom)); // домен и поддомены
  return f.includes(e); // часть имени
}

const blocked = (list, from) => clean(list).find((e) => matches(e, from)) || null;

// Для поиска Gmail: исключить отправителей из списка (-from:…).
const gmailExclude = (list) => clean(list).map((e) => `-from:(${e.replace(/[()"]/g, ' ').trim()})`).join(' ');

module.exports = { clean, matches, blocked, gmailExclude };
