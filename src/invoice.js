'use strict';
// Модуль «Оплаты»: инвойсы по шаблону Google Документа.
// Шаблон заполняет Google Apps Script владельца (веб-приложение): копия шаблона → метки {{…}} → PDF в папке на Диске.
// Программа отправляет скрипту значения меток, получает PDF и шлёт письмо с вложением через Gmail.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const DATE_FORMATS = {
  'd mon yyyy': '4 Dec 2026',
  'dd.mm.yyyy': '11.12.2026',
  'mm/dd/yyyy': '12/11/2026',
  'mon d, yyyy': 'Dec 11, 2026',
  'yyyy-mm-dd': '2026-12-11'
};
const SUM_FORMATS = {
  'plain-comma': '1000,00',
  'space-comma': '1 000,00',
  'comma-dot': '1,000.00',
  'plain-dot': '1000.00'
};

const DEFAULTS = {
  to: '',
  nextNo: 1,
  noMode: 'date', // 'date' — префикс + ДДММГГГГ даты инвойса (INV-04122026); 'seq' — по порядку
  noPrefix: 'INV-',
  dateFmt: 'd mon yyyy',
  sumFmt: 'plain-comma',
  tags: { no: 'INVNO', start: 'SD', due: 'DD', sum: 'SUM' },
  dueDays: 10, // срок оплаты = дата инвойса + 10 дней
  subject: '', // письмо без темы и текста — только PDF во вложении
  body: ''
};

class InvoiceError extends Error {}

const pad = (n) => String(n).padStart(2, '0');

// «2026-12-11» → Date (местная полночь). Принимает и Date.
function parseDate(v) {
  if (v instanceof Date && !isNaN(v)) return v;
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(v || '').trim());
  if (!m) throw new InvoiceError(`Не понял дату «${v}». Нужен формат ГГГГ-ММ-ДД.`);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (isNaN(d) || d.getMonth() !== Number(m[2]) - 1) throw new InvoiceError(`Такой даты нет: «${v}».`);
  return d;
}

function formatDate(v, fmt = DEFAULTS.dateFmt) {
  const d = parseDate(v);
  const dd = pad(d.getDate()), mm = pad(d.getMonth() + 1), y = d.getFullYear();
  if (fmt === 'mm/dd/yyyy') return `${mm}/${dd}/${y}`;
  if (fmt === 'mon d, yyyy') return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${y}`;
  if (fmt === 'yyyy-mm-dd') return `${y}-${mm}-${dd}`;
  if (fmt === 'd mon yyyy') return `${d.getDate()} ${MONTHS[d.getMonth()]} ${y}`;
  return `${dd}.${mm}.${y}`;
}

// «500», «1 250,5», «1,250.50» → 1250.5
function parseSum(v) {
  if (typeof v === 'number') return v;
  let s = String(v || '').replace(/[^\d.,-]/g, '');
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  const n = Number(s);
  if (!s || !isFinite(n)) throw new InvoiceError(`Не понял сумму «${v}».`);
  return n;
}

function formatSum(v, fmt = DEFAULTS.sumFmt) {
  const n = parseSum(v);
  if (n <= 0) throw new InvoiceError('Сумма должна быть больше нуля.');
  const [int, frac] = (Math.round(n * 100) / 100).toFixed(2).split('.');
  if (fmt === 'plain-dot') return `${int}.${frac}`;
  if (fmt === 'plain-comma') return `${int},${frac}`;
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, fmt === 'comma-dot' ? ',' : ' ');
  return fmt === 'comma-dot' ? `${grouped}.${frac}` : `${grouped},${frac}`;
}

const fill = (tpl, fields) => String(tpl || '').replace(/\{\{([^{}\s]+)\}\}/g, (m, k) => (k in fields ? fields[k] : m));

// Настройки модуля, с умолчаниями
function normalize(c = {}) {
  const tags = { ...DEFAULTS.tags, ...(c.tags || {}) };
  for (const k of Object.keys(tags)) tags[k] = String(tags[k] || DEFAULTS.tags[k]).replace(/[{}\s]/g, '') || DEFAULTS.tags[k];
  const no = Number.parseInt(c.nextNo, 10);
  return {
    to: String(c.to || '').trim(),
    nextNo: Number.isFinite(no) && no > 0 ? no : DEFAULTS.nextNo,
    noMode: c.noMode === 'seq' ? 'seq' : 'date',
    noPrefix: typeof c.noPrefix === 'string' ? c.noPrefix.replace(/[{}]/g, '').trim() : DEFAULTS.noPrefix,
    dateFmt: DATE_FORMATS[c.dateFmt] ? c.dateFmt : DEFAULTS.dateFmt,
    sumFmt: SUM_FORMATS[c.sumFmt] ? c.sumFmt : DEFAULTS.sumFmt,
    tags,
    dueDays: DEFAULTS.dueDays,
    subject: typeof c.subject === 'string' ? c.subject : DEFAULTS.subject,
    body: typeof c.body === 'string' ? c.body : DEFAULTS.body
  };
}

// Номер инвойса, если владелец не назвал свой: INV-ДДММГГГГ по дате инвойса или по порядку
function autoNumber(c, date = new Date()) {
  if (c.noMode === 'seq') return c.noPrefix + c.nextNo;
  const d = parseDate(date);
  return c.noPrefix + pad(d.getDate()) + pad(d.getMonth() + 1) + d.getFullYear();
}

// Что пойдёт в шаблон и в письмо. Метки письма — те же, что в шаблоне.
function prepare(cfg, { start, due, amount, to, number } = {}, now = new Date()) {
  const c = normalize(cfg);
  // дата инвойса — сегодня, срок оплаты — через 10 дней
  if (!start) start = now;
  if (!due) { const d = parseDate(start); due = new Date(d.getFullYear(), d.getMonth(), d.getDate() + c.dueDays); }
  if (parseDate(due) < parseDate(start)) throw new InvoiceError('Срок оплаты раньше даты инвойса.');
  const rcpt = String(to || c.to || '').trim();
  if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+(\s*,\s*[^\s@,]+@[^\s@,]+\.[^\s@,]+)*$/.test(rcpt)) throw new InvoiceError(rcpt ? `Неверный адрес «${rcpt}».` : 'Кому отправить? Укажите адрес в настройках: Модули → Оплаты → «Кому».');
  const no = number != null && String(number).trim() ? String(number).trim() : autoNumber(c, start);
  const fields = {
    [c.tags.no]: no,
    [c.tags.start]: formatDate(start, c.dateFmt),
    [c.tags.due]: formatDate(due, c.dateFmt),
    [c.tags.sum]: formatSum(amount, c.sumFmt)
  };
  return {
    no, to: rcpt, fields,
    sum: fields[c.tags.sum], date: fields[c.tags.start], due: fields[c.tags.due],
    subject: fill(c.subject, fields),
    body: fill(c.body, fields),
    name: `Invoice ${no}`
  };
}

// Вызов веб-приложения Apps Script. fetchImpl — для тестов.
async function generate({ url, secret }, prep, { fetchImpl = globalThis.fetch, timeoutMs = 60000 } = {}) {
  if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(String(url || ''))) throw new InvoiceError('Не указан адрес скрипта (Модули → Оплаты → «Адрес скрипта»): он начинается с https://script.google.com/macros/s/…');
  if (!secret) throw new InvoiceError('Не указан пароль скрипта (Модули → Оплаты).');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res, txt;
  try {
    // Apps Script отвечает переадресацией; fetch проходит её сам
    res = await fetchImpl(url, {
      method: 'POST', redirect: 'follow', signal: ctl.signal,
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ secret, name: prep.name, fields: prep.fields })
    });
    txt = await res.text();
  } catch (e) {
    throw new InvoiceError(e.name === 'AbortError' ? 'Скрипт Google не ответил за минуту.' : `Не удалось связаться со скриптом Google: ${e.message}`);
  } finally {
    clearTimeout(timer);
  }
  let r;
  try { r = JSON.parse(txt); } catch (_) {
    if (/<html/i.test(txt || '')) throw new InvoiceError('Скрипт Google вернул страницу вместо ответа. Проверьте развертывание: «Веб-приложение», запуск «от имени: Я», доступ «Все».');
    throw new InvoiceError(`Скрипт Google ответил непонятно (HTTP ${res && res.status}).`);
  }
  if (!r || !r.ok) throw new InvoiceError(`Скрипт Google: ${(r && r.error) || 'ошибка'}`);
  if (!r.pdfBase64) throw new InvoiceError('Скрипт Google не вернул PDF.');
  return { pdf: Buffer.from(r.pdfBase64, 'base64'), pdfName: r.pdfName || `${prep.name}.pdf`, pdfUrl: r.pdfUrl || '', docUrl: r.docUrl || '' };
}

module.exports = { autoNumber, InvoiceError, DEFAULTS, DATE_FORMATS, SUM_FORMATS, normalize, prepare, generate, formatDate, formatSum, parseSum, fill };
