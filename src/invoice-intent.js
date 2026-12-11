'use strict';
// «Отправь инвойс на тысячу триста» — разбор без Claude: команда и сумма (цифрами или словами).

const UNITS = { ноль: 0, один: 1, одна: 1, одну: 1, одного: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9,
  десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19 };
const TENS = { двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60, семьдесят: 70, восемьдесят: 80, девяносто: 90 };
const HUNDREDS = { сто: 100, двести: 200, триста: 300, четыреста: 400, пятьсот: 500, шестьсот: 600, семьсот: 700, восемьсот: 800, девятьсот: 900 };
const THOUSAND = /^(тысяч[аиуе]?|тыщ[аиу]?|тыс|штук[аиу]?|косар[ьяей]?|кусок|куска)$/;
const SKIP = /^(и|долларов|доллара|доллар|баксов|бакса|бакс|usd|\$|дол|долл|сумму|сумма|на|в|размере|ровно)$/;

// «1 300», «1300», «1.300,50», «1,5» → число; иначе null
function digits(s) {
  const m = /(\d[\d\s.,]*)/.exec(s);
  if (!m) return null;
  let v = m[1].trim().replace(/\s+/g, '');
  if (/^\d{1,3}([.,]\d{3})+$/.test(v)) v = v.replace(/[.,]/g, ''); // 1.300 / 1,300 — разделитель тысяч
  else if (v.includes(',') && v.includes('.')) v = v.lastIndexOf(',') > v.lastIndexOf('.') ? v.replace(/\./g, '').replace(',', '.') : v.replace(/,/g, '');
  else v = v.replace(',', '.');
  const n = Number(v.replace(/[.,]$/, ''));
  if (!isFinite(n)) return null;
  // «1,5 тысячи», «2 тысячи»
  return /^\s*[\d\s.,]+\s*(тысяч|тыщ|тыс|к\b)/.test(s.slice(m.index)) ? n * 1000 : n;
}

// «тысячу триста», «полторы тысячи», «две тысячи пятьсот пятьдесят» → число; иначе null
function words(s) {
  const ws = s.toLowerCase().replace(/ё/g, 'е').split(/[^a-zа-я$]+/).filter(Boolean);
  let total = 0, cur = 0, any = false;
  for (const w of ws) {
    if (w === 'полторы' || w === 'полтора') { cur += 1.5; any = true; continue; }
    if (w === 'полтысячи') { total += 500; any = true; continue; }
    if (w in UNITS) { cur += UNITS[w]; any = true; continue; }
    if (w in TENS) { cur += TENS[w]; any = true; continue; }
    if (w in HUNDREDS) { cur += HUNDREDS[w]; any = true; continue; }
    if (THOUSAND.test(w)) { total += (cur || 1) * 1000; cur = 0; any = true; continue; }
    if (SKIP.test(w)) continue;
    if (any) break; // число закончилось
  }
  return any ? total + cur : null;
}

function parseAmount(s) {
  const t = String(s || '');
  const d = digits(t);
  if (d != null && d > 0) return Math.round(d * 100) / 100;
  const w = words(t);
  return w != null && w > 0 ? w : null;
}

const VERB = /^(отправ|выстав|пошл|скин|сдела|созда|выпиш|кинь|кини)/;
const NOUN = /^(инвойс|инвоис|инвойз|invoice)/;

// Команда «отправь инвойс на …»: { amount, rest } или null, если это не про инвойс.
function parseInvoice(text) {
  const t = String(text || '').toLowerCase().replace(/ё/g, 'е');
  const ws = t.split(/[^a-zа-я0-9$.,]+/).filter(Boolean);
  const ni = ws.findIndex((w) => NOUN.test(w));
  if (ni < 0) return null;
  // глагол перед «инвойс» (не дальше трёх слов) или фраза начинается с «инвойс»
  const before = ws.slice(Math.max(0, ni - 3), ni);
  if (ni > 0 && !before.some((w) => VERB.test(w))) return null;
  // сумма — после «инвойс»: «на тысячу», «на сумму 1300 долларов»
  const after = t.slice(t.indexOf(ws[ni]) + ws[ni].length);
  return { amount: parseAmount(after), rest: after.trim() };
}

module.exports = { parseInvoice, parseAmount };
