'use strict';
// Напоминания без Claude: «напомни через 20 минут выключить плиту», «добавь напоминание завтра в 9 позвонить маме»,
// «каждый день в 9 напоминай про таблетки», «какие у меня напоминания», «отмени напоминание про плиту».
// Разбор по словам (числа — и цифрами, и словами: Vosk пишет «в пятнадцать тридцать»).
// Если время сказано так, что правила его не поняли, — время достаёт локальная модель (Qwen), см. llmPrompt/parseLlm.

const UNITS = { ноль: 0, один: 1, одна: 1, одну: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9,
  десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16, семнадцать: 17,
  восемнадцать: 18, девятнадцать: 19 };
const TENS = { двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50 };
// «в половине шестого» — 5:30
const ORD_GEN = { первого: 1, второго: 2, третьего: 3, четвертого: 4, пятого: 5, шестого: 6, седьмого: 7, восьмого: 8, девятого: 9,
  десятого: 10, одиннадцатого: 11, двенадцатого: 12 };
const WEEKDAYS = [['воскресен'], ['понедельн'], ['вторник'], ['сред'], ['четверг'], ['пятниц'], ['суббот']];
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const WD_ACC = ['воскресенье', 'понедельник', 'вторник', 'среду', 'четверг', 'пятницу', 'субботу'];

// Слова → токены; «15:30» / «15.30» → «15 30»; числа словами → цифры («двадцать пять» → «25»).
function tokens(text) {
  // Те же слова в исходном виде (имена с большой буквы, «ё») — для текста напоминания.
  const orig = String(text || '')
    .replace(/(\d{1,2})[:.](\d{2})(?!\d)/g, '$1 $2')
    .replace(/[^a-zA-Zа-яА-ЯёЁ0-9\s-]/g, ' ').replace(/(^|\s)-+|-+(\s|$)/g, ' ')
    .split(/\s+/).filter(Boolean)
    .filter((w) => !/^(э+|эм+|мм+|а-а(-а)*|ааа+|м-м(-м)*|э-э(-э)*|кхм)$/.test(w.toLowerCase().replace(/ё/g, 'е')));
  const raw = orig.map((w) => w.toLowerCase().replace(/ё/g, 'е'));
  const out = [], o = [];
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i];
    if (w in TENS) {
      const two = raw[i + 1] in UNITS && UNITS[raw[i + 1]] > 0 && UNITS[raw[i + 1]] < 10;
      out.push(String(TENS[w] + (two ? UNITS[raw[i + 1]] : 0))); o.push(out[out.length - 1]);
      if (two) i++;
    } else if (w in UNITS) { out.push(String(UNITS[w])); o.push(out[out.length - 1]); }
    else { out.push(w); o.push(orig[i]); }
  }
  out.orig = o;
  return out;
}
const isNum = (w) => /^\d+$/.test(w || '');
const startsAny = (w, stems) => stems.some((s) => (w || '').startsWith(s));

// ---------- Что это за просьба ----------
const TRIGGER = /^(напомн|напомин)/;           // напомни, напомнить, напоминай, напоминание, напоминалку
const LIST_RE = /(какие|какое|список|покажи|перечисли|скажи|что\s+(у\s+меня\s+)?(за\s+)?)\S*.*напомин|напомин\S*\s+(у\s+меня\s+)?(есть|стоят|поставлены)\??$/;
const CANCEL_RE = /^(отмени|отменить|удали|удалить|убери|убрать|сними|снять|выключи|выключить)\s/;
// «напомни, кто написал …» — вопрос на знания, а не напоминание.
const QUESTION = new Set(['кто', 'как', 'где', 'какой', 'какая', 'какое', 'какие', 'каким', 'сколько', 'почему', 'зачем', 'чем', 'куда', 'откуда', 'чей', 'чья']);
const LEAD = new Set(['слушай', 'ну', 'а', 'так', 'эй', 'помощник', 'пожалуйста', 'плиз', 'давай', 'ка', 'мне', 'нам', 'пожалуй',
  'добавь', 'добавить', 'поставь', 'поставить', 'создай', 'создать', 'сделай', 'сделать', 'установи', 'установить', 'запиши', 'записать',
  'заведи', 'новое', 'новую', 'одно', 'ещё', 'еще', 'запланируй', 'запланировать', 'мне', 'себе']);
// Вводные слова, которые не входят в суть («добавь напоминание …»); неопределённая форма («сделать зарядку») — входит.
const LEAD_CUT = new Set([...LEAD].filter((w) => !/ть$/.test(w)));
const GLUE = new Set(['что', 'чтобы', 'чтоб', 'про', 'о', 'об', 'насчет', 'на', 'том', 'тем', 'мне', 'пожалуйста', 'нужно', 'надо', 'с', 'текстом', 'текст']);
const ODD_TAIL = new Set(['и', 'а', 'в', 'на', 'что', 'чтобы', 'про', 'о', 'об', 'пожалуйста', 'мне']);

// ---------- Время ----------
// Находит время в токенах. Возвращает { at: Date | null, inMinutes, repeat, daily, used: Set(индексы) , timeish }
function parseTime(ts, now = new Date()) {
  const used = new Set();
  const mark = (...ix) => ix.forEach((i) => used.add(i));
  let inMinutes = null, hour = null, minute = 0, dayShift = null, weekday = null, part = null, repeat = 'none', daily = false;

  for (let i = 0; i < ts.length; i++) {
    const w = ts[i];
    // «через …»
    if (w === 'через') {
      let j = i + 1, total = 0, ok = false;
      const take = () => {
        const a = ts[j], b = ts[j + 1];
        if (a === 'полчаса') { total += 30; mark(j); j += 1; return true; }
        if (a === 'полторы' && /^минут/.test(b || '')) { total += 1.5; mark(j, j + 1); j += 2; return true; }
        if (a === 'полтора' && /^час/.test(b || '')) { total += 90; mark(j, j + 1); j += 2; return true; }
        if (a === 'пару' || a === 'пара') {
          if (/^минут/.test(b || '')) { total += 2; mark(j, j + 1); j += 2; return true; }
          if (/^час/.test(b || '')) { total += 120; mark(j, j + 1); j += 2; return true; }
        }
        if (/^(час|часа|часик)$/.test(a || '')) { total += 60; mark(j); j += 1; return true; }
        if (/^(минуту|минутку)$/.test(a || '')) { total += 1; mark(j); j += 1; return true; }
        if (/^(сутки)$/.test(a || '')) { total += 1440; mark(j); j += 1; return true; }
        if (isNum(a)) {
          const n = +a;
          if (/^мин/.test(b || '')) { total += n; mark(j, j + 1); j += 2; return true; }
          if (/^час/.test(b || '')) {
            total += n * 60; mark(j, j + 1); j += 2;
            if (ts[j] === 'с' && ts[j + 1] === 'половиной') { total += 30; mark(j, j + 1); j += 2; }
            return true;
          }
          if (/^сек/.test(b || '')) { total += Math.max(1, Math.round(n / 60)); mark(j, j + 1); j += 2; return true; }
          if (/^(дня|день|дней)$/.test(b || '')) { total += n * 1440; mark(j, j + 1); j += 2; return true; }
        }
        return false;
      };
      while (take()) { ok = true; if (ts[j] === 'и') { mark(j); j++; } }
      if (ok) { mark(i); inMinutes = (inMinutes || 0) + total; i = j - 1; }
      continue;
    }
    if (w === 'завтра') { dayShift = 1; mark(i); continue; }
    if (w === 'послезавтра') { dayShift = 2; mark(i); continue; }
    if (w === 'сегодня') { dayShift = 0; mark(i); continue; }
    if (/^(утром|утра)$/.test(w)) { part = 'am'; mark(i); continue; }
    if (/^(днем|дня)$/.test(w) && (hour != null || isNum(ts[i - 1]))) { part = 'day'; mark(i); continue; }
    if (/^(вечером|вечера)$/.test(w)) { part = 'pm'; mark(i); continue; }
    if (/^(ночью|ночи)$/.test(w)) { part = 'night'; mark(i); continue; }
    if (w === 'вечером' || w === 'утром') continue;
    if (w === 'в' && ts[i + 1] === 'полдень') { hour = 12; minute = 0; mark(i, i + 1); i++; continue; }
    if (w === 'в' && ts[i + 1] === 'полночь') { hour = 0; minute = 0; mark(i, i + 1); i++; continue; }
    // «каждый день», «ежедневно», «по будням», «каждую неделю», «каждый понедельник»
    if ((w === 'каждый' || w === 'каждое') && /^(день|утро|вечер)$/.test(ts[i + 1] || '')) {
      daily = true; mark(i, i + 1);
      if (ts[i + 1] === 'утро') part = 'am'; else if (ts[i + 1] === 'вечер') part = 'pm';
      i++; continue;
    }
    if (w === 'ежедневно') { daily = true; mark(i); continue; }
    if (w === 'по' && /^будн/.test(ts[i + 1] || '')) { repeat = 'weekdays'; mark(i, i + 1); i++; continue; }
    if (/^кажд/.test(w) && ts[i + 1] === 'неделю') { repeat = 'weekly'; mark(i, i + 1); i++; continue; }
    if (/^кажд/.test(w)) {
      const d = WEEKDAYS.findIndex((st) => startsAny(ts[i + 1], st));
      if (d >= 0) { repeat = 'weekly'; weekday = d; mark(i, i + 1); i++; continue; }
    }
    // «в понедельник», «во вторник», «в пятницу»
    if ((w === 'в' || w === 'во') && WEEKDAYS.some((st) => startsAny(ts[i + 1], st)) && !/^(среди|средн|средств)/.test(ts[i + 1])) {
      weekday = WEEKDAYS.findIndex((st) => startsAny(ts[i + 1], st)); mark(i, i + 1); i++; continue;
    }
    // «в половине шестого»
    if ((w === 'в' || w === 'к') && /^половин/.test(ts[i + 1] || '') && ORD_GEN[ts[i + 2]]) {
      hour = ORD_GEN[ts[i + 2]] - 1; minute = 30; mark(i, i + 1, i + 2); i += 2; continue;
    }
    // «в 15 30», «в 15 часов 30 минут», «в 9», «к 10», «на 15 30», «в час дня»
    if ((w === 'в' || w === 'к' || w === 'на' || w === 'около') && (isNum(ts[i + 1]) || (ts[i + 1] === 'час' && /^(дня|ночи)$/.test(ts[i + 2] || '')))) {
      let j = i + 1;
      const h = ts[j] === 'час' ? 1 : +ts[j];
      // «на 5 минут» — это не время суток
      if (/^(мин|сек)/.test(ts[j + 1] || '') || (w === 'на' && /^(дн|день|недел|час)/.test(ts[j + 1] || ''))) continue;
      if (h > 23) continue;
      mark(i, j); j++;
      let m = 0;
      if (/^час/.test(ts[j] || '')) { mark(j); j++; }
      if (isNum(ts[j]) && +ts[j] < 60 && !/^(час|часа|часов|дня|дней|день|недели|недель|раз|раза)$/.test(ts[j + 1] || '')) {
        m = +ts[j]; mark(j); j++;
        if (/^мин/.test(ts[j] || '')) { mark(j); j++; }
      } else if (ts[j] === 'ровно') { mark(j); j++; }
      hour = h; minute = m; i = j - 1; continue;
    }
  }

  let at = null;
  if (inMinutes != null) at = new Date(now.getTime() + Math.round(inMinutes * 60000));
  else if (hour != null || dayShift != null || weekday != null) {
    if (hour == null) { hour = part === 'pm' ? 19 : part === 'am' ? 9 : 9; minute = 0; }
    let h = hour;
    if (part === 'pm' || part === 'day') { if (h < 12) h += 12; if (part === 'day' && h > 18) h -= 12; }
    else if (part === 'night' && h === 12) h = 0;
    else if (part === 'am' && h === 12) h = 0;
    const d = new Date(now);
    d.setSeconds(0, 0);
    d.setHours(h, minute);
    if (weekday != null) {
      let add = (weekday - now.getDay() + 7) % 7;
      if (add === 0 && d <= now) add = 7;
      d.setDate(d.getDate() + add);
    } else if (dayShift != null) d.setDate(d.getDate() + dayShift);
    else if (d <= now) {
      // «в 3» в 14:00 — это 15:00, а не завтра в 3 ночи (для разовых); иначе — завтра
      const pm = new Date(d); pm.setHours(h + 12);
      if (part == null && h >= 1 && h <= 11 && pm > now && repeat === 'none' && !daily) d.setHours(h + 12);
      else d.setDate(d.getDate() + 1);
    }
    if (repeat === 'weekdays') while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
    at = d;
  }
  // В тексте вообще есть что-то похожее на время — тогда стоит спросить модель (иначе — переспросить пользователя).
  const timeish = ts.some((w, i) => isNum(w) || (/^(к|перед|после|до)$/.test(ts[i - 1] || '') && /^(обед|ужин|завтрак|вечер|утр|ноч)/.test(w)) || /^(через|утр|вечер|ноч|днем|завтра|послезавтра|полчас|полтор|час|минут|понедельн|вторник|сред[уа]|четверг|пятниц|суббот|воскресен|полдень|полночь|половин)/.test(w));
  return { at, inMinutes, repeat, daily, used, timeish, hour, minute };
}

// Суть напоминания — всё, что осталось без служебных слов и времени.
function whatOf(ts, used) {
  const ix = ts.map((_, i) => i).filter((i) => !used.has(i));
  while (ix.length && (GLUE.has(ts[ix[0]]) || LEAD_CUT.has(ts[ix[0]]))) ix.shift();
  while (ix.length && ODD_TAIL.has(ts[ix[ix.length - 1]])) ix.pop();
  const src = ts.orig || ts;
  return ix.map((i) => src[i]).join(' ');
}

// Разбор просьбы. null — это не про напоминания.
// { op: 'list' } | { op: 'cancel', query } | { op: 'add', text, at, inMinutes, repeat, daily, timeish }
function parseReminder(text, now = new Date()) {
  const plain = String(text || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9:\s-]/g, ' ').replace(/\s+/g, ' ').trim();
  // «отложи на 10 минут» — после сработавшего напоминания
  const snooze = /^(ну\s+|давай\s+)?(отложи|отложить)\s/.test(plain + ' ');
  if (!/напомин|напомн/.test(plain) && !snooze) return null;
  const ts = tokens(text);
  if (snooze) {
    const pt = parseTime(ts.map((w) => (w === 'на' ? 'через' : w)), now);
    return pt.at ? { op: 'add', text: '', again: true, snooze: true, at: pt.at, inMinutes: pt.inMinutes, repeat: 'none', daily: false, timeish: true } : null;
  }
  let k = 0;
  while (k < ts.length && LEAD.has(ts[k]) && !TRIGGER.test(ts[k])) k++;
  const head = ts.slice(k);

  if (LIST_RE.test(plain) && !/(^|\s)(через|в \d|завтра)/.test(plain) && !/^(напомни|напомнить)\s/.test(head.join(' '))) return { op: 'list' };
  if (CANCEL_RE.test(head.join(' ') + ' ')) {
    const ri = head.findIndex((w) => /^напомин/.test(w));
    if (ri < 0 || ri > 3) return null;
    const q = head.slice(ri + 1).filter((w) => !GLUE.has(w) && !/^(все|всё|запланированн|ежедневн)/.test(w));
    return { op: 'cancel', query: q.join(' '), all: head.slice(ri + 1).some((w) => w === 'все') };
  }
  // Начало фразы: «напомни …», «добавь/поставь напоминание …», «запланируй напоминание …», «каждый день в 9 напоминай …»
  const ti = ts.findIndex((w) => TRIGGER.test(w));
  if (ti < 0) return null;
  const before = ts.slice(0, ti);
  const pt = parseTime(ts, now);
  // Перед словом-триггером — только вводные слова и время («через 10 минут напомни …»)
  if (before.some((w, i) => !LEAD.has(w) && !pt.used.has(i))) return null;
  const after = ts.slice(ti + 1);
  let a = 0;
  while (a < after.length && (after[a] === 'мне' || after[a] === 'нам' || after[a] === 'пожалуйста')) a++;
  if (QUESTION.has(after[a]) && !pt.at) return null; // «напомни, как зовут …» — вопрос
  const scheduled = ts.slice(0, ti).includes('запланируй') || ts.slice(0, ti).includes('запланировать');
  const imperf = /^напоминай/.test(ts[ti]);
  const used = new Set(pt.used); used.add(ti);
  for (let i = 0; i < ti; i++) used.add(i);
  // «напомни ещё раз через 10 минут» — то же, что только что сработало
  let again = false;
  ts.forEach((w, i) => {
    if (((w === 'еще' || w === 'ещё') && ts[i + 1] === 'раз') || ((w === 'раз') && (ts[i - 1] === 'еще' || ts[i - 1] === 'ещё')) || w === 'снова' || w === 'опять') { used.add(i); again = true; }
  });
  // «напоминание» как слово-объект: «добавь напоминание», «напоминание на 9 утра»
  const what = whatOf(ts, used);
  return {
    op: 'add', text: what, again, at: pt.at, inMinutes: pt.inMinutes, repeat: pt.repeat,
    daily: pt.repeat === 'none' && (pt.daily || scheduled || (imperf && pt.repeat === 'none' && pt.inMinutes == null && pt.hour != null)),
    timeish: pt.timeish, hour: pt.hour, minute: pt.minute
  };
}

// ---------- Подсказка локальной модели ----------
const pad = (n) => String(n).padStart(2, '0');
const localIso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
function llmPrompt(text, now = new Date()) {
  return [
    'Пользователь просит поставить напоминание. Определи время и суть.',
    `Сейчас ${WD_ACC[now.getDay()].replace('среду', 'среда').replace('пятницу', 'пятница').replace('субботу', 'суббота')}, ${localIso(now)}.`,
    'Ответь ОДНОЙ строкой JSON без пояснений: {"at":"ГГГГ-ММ-ДДTЧЧ:ММ","text":"о чём напомнить, коротко"}',
    'Если время не названо — "at":"". ',
    `Просьба: «${String(text).slice(0, 300)}»`
  ].join('\n') + ' /no_think';
}
function parseLlm(answer, now = new Date()) {
  const m = String(answer || '').match(/\{[\s\S]*?\}/);
  if (!m) return null;
  let j;
  try { j = JSON.parse(m[0]); } catch (_) { return null; }
  const s = String(j.at || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return { at: null, text: String(j.text || '').trim() };
  const d = new Date(s);
  if (isNaN(d) || d.getTime() < now.getTime() - 60000 || d.getTime() - now.getTime() > 365 * 864e5) return { at: null, text: String(j.text || '').trim() };
  return { at: d, text: String(j.text || '').trim() };
}

// ---------- Как сказать время ----------
function sayWhen(at, now = new Date()) {
  const d = new Date(at);
  const t = `${d.getHours()}:${pad(d.getMinutes())}`;
  const day0 = new Date(now); day0.setHours(0, 0, 0, 0);
  const diff = Math.round((new Date(d).setHours(0, 0, 0, 0) - day0) / 864e5);
  if (diff === 0) return `в ${t}`;
  if (diff === 1) return `завтра в ${t}`;
  if (diff === 2) return `послезавтра в ${t}`;
  const wd = WD_ACC[d.getDay()];
  if (diff < 7) return `в${/^в/.test(wd) ? 'о' : ''} ${wd} в ${t}`;
  return `${d.getDate()} ${MONTHS_GEN[d.getMonth()]} в ${t}`;
}
function sayIn(min) {
  const m = Math.round(min);
  const plural = (n, a, b, c) => (n % 10 === 1 && n % 100 !== 11 ? a : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? b : c);
  if (m < 60) return `через ${m} ${plural(m, 'минуту', 'минуты', 'минут')}`;
  const h = Math.floor(m / 60), r = m % 60;
  if (r === 0) return h === 1 ? 'через час' : `через ${h} ${plural(h, 'час', 'часа', 'часов')}`;
  if (h === 1 && r === 30) return 'через полтора часа';
  return `через ${h} ${plural(h, 'час', 'часа', 'часов')} ${r} ${plural(r, 'минуту', 'минуты', 'минут')}`;
}
const cap = (s) => { s = String(s || '').trim(); return s.charAt(0).toUpperCase() + s.slice(1); };
// Суть → фраза для озвучки в момент срабатывания: «выключить плиту» → «Напоминаю: пора выключить плиту.»
function speechOf(what) {
  const w = String(what || '').trim().replace(/[.!?]+$/, '');
  const first = w.split(/\s+/)[0] || '';
  return /(ть|ти|ться|тись)$/.test(first) ? `Напоминаю: пора ${w}.` : `Напоминаю: ${w}.`;
}

module.exports = { parseReminder, parseTime, tokens, llmPrompt, parseLlm, sayWhen, sayIn, speechOf, localIso, cap };
