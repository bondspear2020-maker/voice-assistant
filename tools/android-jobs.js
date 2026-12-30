#!/usr/bin/env node
// Список откликов для Android-приложения «Отклики» (папка android/).
// Приложение видит адрес вакансии в браузере и ищет её в этом списке.
// Репозиторий открытый, поэтому ссылок в списке нет: только отпечатки (HMAC с ключом владельца)
// и зашифрованные подробности (AES-256-GCM, ключ выводится из того же ключа и адреса вакансии).
// Ключ владельца хранится в его таблице «Отклики на вакансии» и в настройках приложения, в git его нет.
//
// Запуск: VA_JOBS_KEY=<ключ> node tools/android-jobs.js <rows.json> [android/jobs.json]
// rows.json — массив строк листа «Отклики»: [компания, вакансия, статус, готовность, дата, ссылка]
// (или объекты { company, title, status, readiness, date, link }).
'use strict';
const crypto = require('crypto');
const fs = require('fs');

// Шаблоны адресов вакансий. Те же самые шаблоны зашиты в приложение и приходят с каждым списком,
// поэтому новый сайт можно добавить здесь, без новой версии приложения.
// Адрес перед сравнением приводится к виду «work.ua/jobs/8824840/»: без https://, www., m. и в нижнем регистре.
const PATTERNS = [
  { site: 'djinni', name: 'Djinni', re: '^djinni\\.co/jobs/(\\d+)' },
  { site: 'workua', name: 'Work.ua', re: '^work\\.ua/(?:[a-z]{2}/)?jobs/(\\d+)' },
  { site: 'robota', name: 'robota.ua', re: '^robota\\.ua/(?:[a-z]{2}/)?company\\d+/vacancy(\\d+)' },
  { site: 'jooble', name: 'Jooble', re: '^(?:[a-z]{2}\\.)?jooble\\.org/(?:[a-z]{2}/)?jdp/(-?\\d+)' },
  { site: 'dou', name: 'DOU', re: '^jobs\\.dou\\.ua/companies/[^/]+/vacancies/(\\d+)' }
];

function normalize(url) {
  return String(url || '').trim().toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^(www\.|m\.)/, '');
}

// Ключ вакансии: «сайт:номер». null — адрес не похож на вакансию.
function keyOf(url, patterns = PATTERNS) {
  const u = normalize(url);
  for (const p of patterns) {
    const m = new RegExp(p.re).exec(u);
    if (m) return p.site + ':' + m[1];
  }
  return null;
}

const mac = (secret, s) => crypto.createHmac('sha256', Buffer.from(secret, 'utf8')).update(s, 'utf8').digest();
const hashKey = (secret, key) => mac(secret, 'job|' + key).toString('hex').slice(0, 32);
const checkOf = (secret) => mac(secret, 'check').toString('hex').slice(0, 16);

function encrypt(secret, key, obj) {
  const text = JSON.stringify(obj);
  const k = mac(secret, 'enc|' + key);
  // Одинаковые данные дают одинаковый шифр — список в git не меняется без нужды.
  const iv = mac(secret, 'iv|' + key + '|' + text).subarray(0, 12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final(), c.getAuthTag()]);
  return Buffer.concat([iv, ct]).toString('base64');
}

function decrypt(secret, key, b64) {
  const buf = Buffer.from(b64, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', mac(secret, 'enc|' + key), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]).toString('utf8'));
}

function rowOf(r) {
  if (Array.isArray(r)) return { company: r[0], title: r[1], status: r[2], readiness: r[3], date: r[4], link: r[5] };
  return r || {};
}

// Собрать список. prev — прошлый jobs.json: если отклики не изменились, дата обновления остаётся прежней.
function build(rows, secret, prev, now = new Date()) {
  if (!secret || String(secret).length < 12) throw new Error('нужен ключ VA_JOBS_KEY (не короче 12 символов)');
  const map = {};
  const skipped = [];
  for (const raw of rows) {
    const r = rowOf(raw);
    const key = keyOf(r.link);
    if (!key) { if (r.link) skipped.push(r.link); continue; }
    const info = { c: r.company || '', t: r.title || '', s: r.status || '', d: r.date || '' };
    if (r.readiness !== null && r.readiness !== undefined && r.readiness !== '') info.r = Number(r.readiness);
    map[hashKey(secret, key)] = encrypt(secret, key, info);
  }
  const items = {};
  for (const h of Object.keys(map).sort()) items[h] = map[h];
  const same = prev && prev.check === checkOf(secret) && JSON.stringify(prev.items) === JSON.stringify(items)
    && JSON.stringify(prev.patterns) === JSON.stringify(PATTERNS);
  return {
    json: { v: 1, updated: same ? prev.updated : now.toISOString(), count: Object.keys(items).length, check: checkOf(secret), patterns: PATTERNS, items },
    skipped,
    changed: !same
  };
}

module.exports = { PATTERNS, normalize, keyOf, hashKey, checkOf, encrypt, decrypt, build };

if (require.main === module) {
  const [rowsFile, outFile = 'android/jobs.json'] = process.argv.slice(2);
  if (!rowsFile) { console.error('Запуск: VA_JOBS_KEY=<ключ> node tools/android-jobs.js <rows.json> [android/jobs.json]'); process.exit(2); }
  const rows = JSON.parse(fs.readFileSync(rowsFile, 'utf8'));
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch (_) {}
  const res = build(rows, process.env.VA_JOBS_KEY, prev);
  fs.writeFileSync(outFile, JSON.stringify(res.json, null, 1) + '\n');
  console.log((res.changed ? 'Обновлён' : 'Без изменений') + ': ' + outFile + ', вакансий: ' + res.json.count);
  if (res.skipped.length) console.log('Не с сайтов вакансий (в список не вошли): ' + res.skipped.length);
}
