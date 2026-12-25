'use strict';
// Локальный обработчик команд — без Claude и без оплаты.
// Дерево решений по основам слов: слово-действие («отправ-») → объект («письм-») → команда «отправить письмо».
// Потом заполняются слоты (получатель, текст), недостающее переспрашивается, перед отправкой — подтверждение.
// Если команда распознана, Claude её больше не видит.

const DICT = require('./intents.json');
const { parseInvoice } = require('./invoice-intent');
const { parseSportCmd } = require('./sport');
const { parseEvening } = require('./evening');
const { parseInterview } = require('./interview');
const { parseScheduleCmd } = require('./schedule');
const { parseJobsCmd } = require('./applications');
const { parseDorama } = require('./dorama-intent');
const { parseCareer } = require('./career');
const RI = require('./reminder-intent');

// ---------- Слова ----------
function words(text) {
  return String(text || '').toLowerCase().replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9@._+\-\s]/g, ' ').replace(/[.\-]+(\s|$)/g, ' ')
    .split(/\s+/).filter(Boolean);
}
const EMAIL_RE = /^[a-z0-9._+\-]+@[a-z0-9\-]+(\.[a-z0-9\-]+)+$/;

// Слово подходит к основе, если начинается с неё и не попало в исключения.
const hasStem = (w, stems, except = []) =>
  stems.some((s) => w.startsWith(s)) && !except.some((e) => w === e || (e.length > 4 && w.startsWith(e)));

// Лёгкий стеммер для имён: Татьяне/Татьяну/Татьяной → татьян, маме → мам, Игорю → игор.
const ENDINGS = ['ами', 'ями', 'ого', 'его', 'ому', 'ему', 'ой', 'ей', 'ою', 'ею', 'ом', 'ем', 'ам', 'ям', 'ах', 'ях', 'ов', 'ев', 'ий', 'ый',
  'а', 'я', 'у', 'ю', 'е', 'и', 'ы', 'о', 'ь', 'й'];
function nameStem(w) {
  w = String(w || '').toLowerCase().replace(/ё/g, 'е');
  if (!/[а-я]/.test(w)) return w;
  for (const e of ENDINGS) if (w.length - e.length >= 3 && w.endsWith(e)) return w.slice(0, -e.length);
  return w;
}
// Совпадение двух форм имени (с учётом беглой гласной: Павел → Павлу).
function sameName(a, b) {
  const lo = (w) => String(w || '').toLowerCase().replace(/ё/g, 'е');
  const A = [lo(a), nameStem(a)], B = [lo(b), nameStem(b)];
  for (const x of A) for (const y of B) {
    if (x === y) return true;
    let p = 0;
    while (p < x.length && p < y.length && x[p] === y[p]) p++;
    if (p >= 3 && p >= Math.min(x.length, y.length) - 1 && Math.abs(x.length - y.length) <= 1) return true;
  }
  return false;
}

// Возможные именительные формы для поиска в Gmail (поиск там по целым словам): Татьяне → татьяна, татьян…
function nameVariants(w) {
  w = String(w || '').toLowerCase().replace(/ё/g, 'е');
  const st = nameStem(w);
  if (!/[а-я]/.test(w)) return [w];
  const v = w.endsWith('ю') ? [st + 'ь', st + 'я', st] : w.endsWith('у') ? [st, st + 'а'] : [st + 'а', st + 'я', st];
  return [...new Set(v)].slice(0, 3);
}

// ---------- Разбор фразы ----------
// Слова с номером исходного токена — чтобы текст письма взять из фразы как есть (с регистром и знаками).
// Звуки-паузы из речи: «э-э-э», «эм», «ммм» — не слова, пропускаем.
const FILLER = /^(э+|э(-э)+|эм+|м+|м(-м)+|а(-а)+|ааа+|кхм)$/;
const FILLER_G = /(^|\s)(э+|э(-э)+|эм+|мм+|м(-м)+|а(-а)+|ааа+|кхм)[,.…]*(?=\s|$)/gi;
function tokens(text) {
  const raw = String(text || '').trim().split(/\s+/).filter(Boolean);
  const out = [];
  raw.forEach((t, i) => words(t).forEach((w) => { if (!FILLER.test(w)) out.push({ w, i }); }));
  return { raw, out };
}
const tailFrom = (raw, i) => raw.slice(i).join(' ').replace(/^[,:;—\-]+\s*/, '').trim();

// «Напиши, что …», «скажи ей, что …», «текст: …» в начале текста письма — служебные слова, в письмо не идут.
const LEAD_VERB = ['напиши', 'напишите', 'скажи', 'скажите', 'передай', 'передайте', 'сообщи', 'сообщите', 'пусть', 'так'];
const LEAD_PRON = ['ей', 'ему', 'им', 'ему,', 'ей,'];
const LEAD_CONJ = ['что', 'чтобы', 'текст', 'текстом', 'сообщением', 'следующее'];
function cleanBody(text) {
  let t = String(text || '').replace(FILLER_G, ' ').replace(/\s+([,.!?…])/g, '$1').replace(/\s{2,}/g, ' ').trim().replace(/^[\s,:;—\-]+/, '');
  for (let k = 0; k < 6; k++) {
    const m = t.match(/^([^\s,:;.!?—]+)[,:;.!?—]*\s*/);
    if (!m || m[0].length >= t.length) break;
    const w = m[1].toLowerCase().replace(/ё/g, 'е');
    const conj = LEAD_CONJ.includes(w);
    if (!conj && !LEAD_VERB.includes(w) && !LEAD_PRON.includes(w)) break;
    t = t.slice(m[0].length).replace(/^[\s,:;—\-]+/, '');
    if (conj) break; // после «что» начинается сам текст
  }
  return t.trim();
}

// → null или { intent, recipient: ['маме'], email, text, free }
// free — слова после получателя без маркера («отправь письмо маме я задержусь»): кто из них имя, а что текст,
// решает обработчик по алиасам (splitFree).
function parse(text, dict = DICT) {
  const { raw, out } = tokens(text);
  const ws = out.map((t) => t.w);
  for (const it of dict.intents) {
    // Команда — в начале фразы: слово-действие среди первых трёх слов («слушай, напиши письмо …»),
    // объект рядом с ним («напиши письмо», «отправь маме письмо»). Слова «напиши письмо» внутри текста команду не создают.
    const a = ws.findIndex((w, i) => i <= (it.actionWithin ?? 2) && hasStem(w, it.action.stems, it.action.except));
    if (a < 0) continue;
    const o = ws.findIndex((w, i) => i !== a && Math.abs(i - a) <= (it.objectNear ?? 3) && hasStem(w, it.object.stems, it.object.except));
    if (o < 0) continue;
    // Где начинается текст письма (по силе признака):
    //  1) кавычки «…» после команды; 2) двоеточие сразу после имени; 3) слово-маркер («что», «текст», «скажи»…) —
    //     только рядом с получателем (до 4 слов после команды), иначе «потому что» внутри текста резало бы письмо.
    const head = Math.max(a, o), headRaw = out[head].i;
    let bodyRaw = -1, quoted = false, m = -1;
    for (let r = headRaw + 1; r < raw.length; r++) if (/^[«"“„]/.test(raw[r])) { bodyRaw = r; quoted = true; break; }
    if (bodyRaw < 0) for (let r = headRaw; r < Math.min(raw.length - 1, headRaw + 5); r++) if (/:$/.test(raw[r])) { bodyRaw = r + 1; break; }
    if (bodyRaw < 0) {
      for (let i = head + 1; i < Math.min(ws.length, head + 5); i++) if (it.textMarkers.includes(ws[i])) { m = i; break; }
      if (m >= 0 && m + 1 < out.length) bodyRaw = out[m + 1].i;
    }
    let end = ws.length;
    if (m >= 0) end = m;
    else if (bodyRaw >= 0) { end = out.findIndex((t) => t.i >= bodyRaw); if (end < 0) end = ws.length; }
    // Стоп-слова («ответь», «перешли», «это письмо»…) смотрим только в самой команде, до текста письма:
    // «…приглашаю её на вот это всё» в тексте команду не отменяет.
    const cmdEnd = bodyRaw >= 0 ? end : Math.min(ws.length, head + 3);
    if ((it.block || []).some((bk) => ws.slice(0, cmdEnd).some((w) => w === bk || (bk.length >= 5 && w.startsWith(bk))))) continue;
    const recipient = [];
    let email = '';
    for (let i = Math.min(a, o); i < end; i++) {
      const w = ws[i];
      if (i === a || i === o) continue;
      if (EMAIL_RE.test(w)) { email = w; continue; }
      if (it.skip.includes(w) || hasStem(w, it.object.stems, it.object.except)) continue;
      recipient.push({ w, i: out[i].i });
    }
    let body = bodyRaw >= 0 ? tailFrom(raw, bodyRaw) : '';
    if (quoted) body = body.replace(/^[«"“„]\s*/, '').replace(/\s*[»"”]+([.!?…]*)\s*$/, '$1');
    body = cleanBody(body);
    return {
      intent: it.id,
      recipient: recipient.map((r) => r.w),
      email,
      text: body,
      // для разбора без маркера: исходные токены каждого слова получателя
      cut: bodyRaw < 0 ? recipient.map((r) => r.i) : null,
      raw
    };
  }
  return null;
}
// Без маркера: первые k слов — получатель, остальное — текст письма. Если email указан прямо — все слова текст.
function splitFree(p, k) {
  if (!p.cut || p.recipient.length <= k) return { recipient: p.recipient, text: p.text };
  return { recipient: p.recipient.slice(0, k), text: cleanBody(tailFrom(p.raw, p.cut[k])) };
}

// ---------- «Открой / закрой …» — программы и папки ----------
// Только фразы целиком из словаря: «открой проводник», «закрой загрузки», «запусти блокнот».
// Если в фразе есть ещё что-то («открой проводник и найди файл») — команда не наша, решает Claude.
const OPEN_RE = /^(откр|запуст|включ)/;
const CLOSE_RE = /^(закр|выключ|выруб)/;
const APP_SKIP = new Set(['мне', 'пожалуйста', 'плиз', 'программу', 'программа', 'приложение', 'папку', 'окно', 'ка', 'ну', 'давай', 'быстро', 'сейчас']);
const LOCATIONS = [
  [/^загрузк/, 'downloads', 'Загрузки'], [/^документ/, 'documents', 'Документы'], [/^рабоч(ий|ем)?$/, 'desktop', 'Рабочий стол', /^стол/],
  [/^(изображени|картинк|фотограф|фото$)/, 'pictures', 'Изображения'], [/^музык/, 'music', 'Музыка'], [/^видео/, 'videos', 'Видео'],
  [/^(этот|мой)$/, 'this_pc', 'Этот компьютер', /^компьютер/], [/^домашн/, 'home', 'Домашняя папка', /^папк/]
];
// фраза → [имя для ответа, что запустить, имя процесса для закрытия]
const APPS = [
  [['проводник'], 'Проводник', null, null],
  [['блокнот'], 'Блокнот', 'notepad', 'notepad'],
  [['калькулятор'], 'Калькулятор', 'calc', 'calculatorapp'],
  [['хром'], 'Chrome', 'chrome', 'chrome'], [['гугл', 'хром'], 'Chrome', 'chrome', 'chrome'], [['chrome'], 'Chrome', 'chrome', 'chrome'],
  [['firefox'], 'Firefox', 'firefox', 'firefox'], [['файрфокс'], 'Firefox', 'firefox', 'firefox'], [['фаерфокс'], 'Firefox', 'firefox', 'firefox'], [['мозиллу'], 'Firefox', 'firefox', 'firefox'], [['мозилла'], 'Firefox', 'firefox', 'firefox'],
  [['edge'], 'Edge', 'msedge', 'msedge'], [['эдж'], 'Edge', 'msedge', 'msedge'],
  [['телеграм'], 'Telegram', 'tg://', 'telegram'], [['телеграмм'], 'Telegram', 'tg://', 'telegram'], [['telegram'], 'Telegram', 'tg://', 'telegram'],
  [['пейнт'], 'Paint', 'mspaint', 'mspaint'], [['паинт'], 'Paint', 'mspaint', 'mspaint'], [['paint'], 'Paint', 'mspaint', 'mspaint'],
  [['ворд'], 'Word', 'winword', 'winword'], [['word'], 'Word', 'winword', 'winword'],
  [['эксель'], 'Excel', 'excel', 'excel'], [['excel'], 'Excel', 'excel', 'excel'],
  [['диспетчер', 'задач'], 'Диспетчер задач', 'taskmgr', 'taskmgr'],
  [['панель', 'управления'], 'Панель управления', 'control', null],
  [['phpstorm'], 'PhpStorm', 'phpstorm64', 'phpstorm64'], [['пхпшторм'], 'PhpStorm', 'phpstorm64', 'phpstorm64']
];
function parseApp(text) {
  const ws = words(text).filter((w) => !APP_SKIP.has(w));
  if (!ws.length) return null;
  const op = OPEN_RE.test(ws[0]) ? 'open' : CLOSE_RE.test(ws[0]) ? 'close' : null;
  if (!op) return null;
  const rest = ws.slice(1);
  if (!rest.length) return null;
  // папки Windows: «открой загрузки», «открой рабочий стол»
  for (const [re, loc, label, re2] of LOCATIONS) {
    if (re.test(rest[0]) && (re2 ? rest.length === 2 && re2.test(rest[1]) : rest.length === 1)) return { op, kind: 'folder', location: loc, label };
  }
  if (op === 'close' && /^(все|всё)$/.test(rest[0]) && rest.length === 2 && /^(папк|окна|проводник)/.test(rest[1])) return { op, kind: 'explorer', label: 'Проводник', all: true };
  if (op === 'close' && rest.length === 1 && /^папк/.test(rest[0])) return { op, kind: 'explorer', label: 'Проводник', all: true };
  for (const [ph, label, target, proc] of APPS) {
    const ok = ph.length === rest.length && ph.every((p, i) => rest[i] === p || (p.length >= 4 && rest[i].startsWith(p.slice(0, -1)) && rest[i].length <= p.length + 1));
    if (!ok) continue;
    if (!target && !proc && label !== 'Проводник') return null;
    if (label === 'Проводник') return { op, kind: 'explorer', label, all: op === 'close' };
    if (op === 'close' && !proc) return null;
    return { op, kind: 'app', label, target, proc };
  }
  return null;
}

// ---------- «Напиши Тане: …» — сообщение в Telegram ----------
// Чат называется голосом: «имя для голоса» или название из списка отслеживаемых чатов (настройки → Telegram).
// Формы: «напиши в чат Семья едем в восемь», «напиши Тане привет», «телеграм, напиши маме: я задержусь».
// Отправляется сразу, без подтверждения (так попросил владелец), поэтому нужен глагол «напиши / отправь / передай…»
// и чат из списка. «Письмо», «почта» — это почта, не сюда. Чат не из списка — решает Claude (с подтверждением).
const TG_VERB = /^(напиш|отправ|пошл|скаж|передай|передайте|черкн|ответь|ответьте)/;
const TG_WORD = /^(телеграм|телеграмм|telegram|тг|телеге|телега)/;
const TG_SKIP = new Set(['в', 'во', 'на', 'чат', 'чате', 'чату', 'группу', 'группе', 'сообщение', 'сообщением', 'мне', 'пожалуйста', 'ну', 'давай', 'ка', 'с', 'со', 'для', 'к', 'слушай']);
const MAIL_OBJ = /^(письм|email|имейл|емейл|мейл|почт|электронк)/;
// Имя чата и его алиасы (несколько — через запятую: «Виктория Максимова, Вика»).
function tgAliases(c) { return [c.name, ...String(c.title || '').split(/[,;]/)].map((a) => words(a)).filter((a) => a.length); }
// «Виктории» ~ «Viktoria», «Атмологии» ~ «Atmology»: сравнение и в латинице (имена в Cliq часто латиницей).
const LAT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
// Victoria = Виктория = Viktoriya, Maksymova = Максимова: c→k, y/j→i, повторы букв схлопываем.
const lat = (x) => String(x || '').toLowerCase().replace(/[а-яё]/g, (c) => LAT[c]).replace(/[^a-z0-9]/g, '').replace(/ck/g, 'k').replace(/c(?!h)/g, 'k').replace(/kh/g, 'h').replace(/ks/g, 'x').replace(/[yj]/g, 'i').replace(/([a-z])\1+/g, '$1');
function nameLike(w, r) {
  if (sameName(w, r)) return true;
  const a = lat(w), b = lat(nameStem(r));
  return b.length >= 3 && a.length >= 3 && (a === b || a.startsWith(b) || b.startsWith(a)) && Math.abs(a.length - b.length) <= 2;
}
// Сколько слов с позиции i — имя чата: самый длинный префикс (до 3 слов), совпавший с алиасом. → { chats, k }
function matchTgChat(ws, i, chats, full = false) {
  for (let k = Math.min(3, ws.length - i); k >= 1; k--) {
    const rec = ws.slice(i, i + k);
    const found = chats.filter((c) => tgAliases(c).some((al) => {
      const hit = rec.filter((r) => al.some((w) => nameLike(w, r))).length;
      return hit === rec.length && (!full || hit === al.length);
    }));
    if (found.length) return { chats: found, k };
  }
  return null;
}
// Zoho Cliq — те же формы, но с названием мессенджера: «напиши в клик Виктории: …», «напиши в клик Атмология …».
const CLIQ_WORD = /^(клик|клике|клику|клика|кликом|cliq|click|клиг)$/;
// word — слово мессенджера; need — без него команда не наша (для Cliq обязательно, иначе это Telegram).
function parseTg(text, chats, { word = TG_WORD, need = false } = {}) {
  if (!chats || !chats.length) return null;
  const { raw, out } = tokens(text);
  const ws = out.map((t) => t.w);
  if (!ws.length) return null;
  if (ws.slice(0, 5).some((w) => MAIL_OBJ.test(w) && w !== 'почти')) return null;
  if (word === TG_WORD && ws.slice(0, 5).some((w) => CLIQ_WORD.test(w))) return null; // «в клик» — это не Телеграм
  let seen = false;
  let i = 0, verb = false;
  // вступление: «слушай», «телеграм», «в телеграм», «напиши», «отправь сообщение»
  // обращение к помощнику перед командой: «Квинн, напиши в чат …» (слово с запятой, а за ним глагол)
  if (ws.length > 2 && !TG_VERB.test(ws[0]) && !TG_WORD.test(ws[0]) && TG_VERB.test(ws[1]) && /[,!]$/.test(raw[out[0].i]) && out[1].i === out[0].i + 1) i = 1;
  for (let n = 0; n < 6 && i < ws.length; n++) {
    const w = ws[i];
    if (word.test(w)) { seen = true; i++; continue; }
    if (!verb && i <= 2 && TG_VERB.test(w) && !/^(написал|отправил|отправлен|сказал|ответил)/.test(w)) { verb = true; i++; continue; }
    if (TG_SKIP.has(w)) { i++; continue; }
    break;
  }
  if (!verb || (need && !seen)) return null;
  const m = matchTgChat(ws, i, chats);
  if (!m) return null;
  let j = i + m.k;
  // после имени: «в телеграм», «в телеграме», «сообщение»
  while (j < ws.length && (word.test(ws[j]) || /^сообщени/.test(ws[j]) || (ws[j] === 'в' && j + 1 < ws.length && word.test(ws[j + 1])))) { if (word.test(ws[j])) seen = true; j++; }
  if (need && !seen) return null;
  const body = j < out.length ? tgBody(tailFrom(raw, out[j].i)) : '';
  return { chats: m.chats, name: ws.slice(i, i + m.k).join(' '), text: body.replace(/^[«"“„]\s*/, '').replace(/\s*[»"”]+([.!?…]*)\s*$/, '$1') };
}
const tgName = (c) => c.name || c.title;
// Текст после имени чата: «Семья, а, и сообщение: едем» → «едем». Убираем паузы-«а,» и связку «и сообщение / текст».
function tgBody(text) {
  let t = String(text || '');
  for (let k = 0; k < 4; k++) {
    const before = t;
    t = t.replace(/^[\s,:;.…—\-]+/, '')
      .replace(/^(а|э|ну|эм|мм|и)[,.…]+\s*/i, '')
      .replace(/^(?:(?:и|а|вот)\s+)?(?:сообщени[еяю]|текст(?:ом)?|с\s+текстом)(?=$|[\s,:;.…—\-])[\s,:;.…—\-]*/i, '');
    if (t === before) break;
  }
  return cleanBody(t);
}

// ---------- Получатель ----------
// contacts: [{ name: 'Мама, Татьяна', email }] — имя может содержать несколько алиасов через запятую.
function matchContacts(recipient, contacts, strict = false) {
  if (!recipient.length) return [];
  const scored = [];
  for (const c of contacts || []) {
    const aliases = String(c.name || '').split(/[,;]/).map((s) => words(s)).filter((a) => a.length);
    let best = 0;
    for (const al of aliases) {
      const hit = recipient.filter((r) => al.some((w) => sameName(w, r))).length;
      if (hit === recipient.length && hit === al.length) best = Math.max(best, 3); // полностью
      else if (hit === recipient.length) best = Math.max(best, 2);                // «Татьяне» → «Татьяна Иванова»
      else if (hit) best = Math.max(best, 1);
    }
    const local = String(c.email || '').toLowerCase().split('@')[0];
    if (!best && recipient.some((r) => r.length >= 3 && local.includes(r))) best = 1;
    if (strict && best < 2) best = 0;
    if (best) scored.push({ ...c, score: best });
  }
  const top = Math.max(0, ...scored.map((s) => s.score));
  return scored.filter((s) => s.score === top).map(({ score, ...c }) => c);
}

// Дательный → именительный для ответа голосом не делаем: называем так, как записано в алиасах.
const displayName = (c) => String(c.name || c.email).split(/[,;]/)[0].trim() || c.email;

const answerIs = (text, list) => {
  const ws = words(text), joined = ws.join(' ');
  return list.some((y) => (y.includes(' ') ? joined.startsWith(y) : ws[0] === y));
};
const isNo = (t) => answerIs(t, DICT.no);
const isYes = (t) => !isNo(t) && words(t).some((w) => DICT.yes.includes(w));

const ORD = ['перв', 'втор', 'трет', 'четв', 'пят'];
function pickCandidate(text, list) {
  const ws = words(text);
  const ord = ws.map((w) => ORD.findIndex((o) => w.startsWith(o))).find((i) => i >= 0);
  if (ord != null && ord >= 0 && list[ord]) return list[ord];
  const byMail = list.filter((c) => ws.some((w) => w.length >= 3 && c.email.toLowerCase().includes(w)));
  if (byMail.length === 1) return byMail[0];
  const byName = matchContacts(ws.filter((w) => !DICT.yes.includes(w)), list);
  return byName.length === 1 ? byName[0] : null;
}

function subjectOf(body) {
  const w = String(body).replace(/\s+/g, ' ').trim().split(' ');
  let s = w.slice(0, 6).join(' ').replace(/[.,;:!?]+$/, '');
  if (w.length > 6) s += '…';
  return s.charAt(0).toUpperCase() + s.slice(1);
}
const cap = (s) => { s = String(s).trim(); return s.charAt(0).toUpperCase() + s.slice(1); };

// ---------- Диалог ----------
// deps: { contacts(), findContact(name) → [{name,email}], sendEmail({to,subject,text}), mailReady(), gender() }
// handle(text) → null (не наше — пусть решает Claude) или { reply, done, sent? }
class IntentHandler {
  constructor(deps, { ttl = 90000, now = () => Date.now() } = {}) {
    this.deps = deps; this.ttl = ttl; this.now = now; this.state = null;
  }
  get pending() { return !!this.state && this.now() < this.state.until; }
  reset() { this.state = null; }

  f(m, w) { return this.deps.gender && this.deps.gender() === 'female' ? w : m; }

  async doramaCmd(dr) {
    const d = this.deps.dorama;
    const R = (reply, extra = {}) => ({ reply, done: true, dorama: true, ...extra });
    try {
      if (dr.action === 'add') {
        const r = await d.addByQuery(dr.query);
        return R(r.existed ? `«${r.item.title}» уже в списке «Смотрю».` : `${this.f('Добавил', 'Добавила')} в «Смотрю»: «${r.item.title}»${r.item.year ? ' (' + r.item.year + ')' : ''}.`);
      }
      if (dr.action === 'finish') {
        const r = await d.finish(dr.query);
        return r ? R(`«${r.title}» — в «Просмотрено». Больше не буду ${this.f('её', 'её')} предлагать.`) : R(`Не ${this.f('нашёл', 'нашла')} «${dr.query}».`, { error: true });
      }
      if (dr.action === 'list') {
        const l = d.list();
        return R(l.length ? 'Сейчас смотрите: ' + l.map((x) => `«${x.title}»`).join(', ') + '.' : 'Список «Смотрю» пуст. Скажите «я смотрю дораму …».');
      }
      if (dr.action === 'watched') {
        const l = d.watched();
        return R(l.length ? `Просмотрено ${l.length}: ` + l.slice(0, 10).map((x) => `«${x.title}»`).join(', ') + (l.length > 10 ? ' и другие.' : '.') : 'В «Просмотрено» пока пусто.');
      }
      const r = await d.suggest(dr.filters || {});
      const n = r.sections.reduce((a, s) => a + s.items.length, 0);
      return R(n ? 'Подборка дорам — на экране.' : (r.sections.find((s) => s.note) || { note: 'Ничего не нашлось.' }).note);
    } catch (e) {
      return R(e.message, { error: true });
    }
  }

  // Инвойс: сумма из фразы (если не разобрали — спрашиваем локальную модель), остальное подставит модуль «Оплаты».
  // deps.invoiceOff() — модуль не подключён; deps.invoicePreview({ amount }) — что уйдёт; deps.invoiceApprove(p) — окно «Отправить?»;
  // deps.sendInvoice({ amount }) — заполнить шаблон, получить PDF и отправить.
  async invoice(inv, text) {
    const R = (reply, extra = {}) => ({ reply, done: true, invoice: true, ...extra });
    if (this.deps.invoiceOff && this.deps.invoiceOff()) return R('Модуль «Оплаты» не подключён. Его можно подключить в настройках: Модули → Шаблоны → Оплаты → «Подключить».', { error: true });
    let amount = inv.amount;
    if (amount == null && inv.rest && this.deps.llm) {
      try {
        const ans = String(await this.deps.llm(`/no_think Из фразы «${text}» выпиши сумму денег одним числом, цифрами, без слов и валюты. Если суммы нет — ответь 0.`));
        const m = /\d+(?:[.,]\d+)?/.exec(ans.replace(/(\d)\s+(?=\d{3}\b)/g, '$1'));
        if (m && Number(m[0].replace(',', '.')) > 0) amount = Number(m[0].replace(',', '.'));
      } catch (_) {}
    }
    if (amount == null) return R('На какую сумму? Скажите, например: «отправь инвойс на тысячу».', { error: true });
    let p;
    try { p = this.deps.invoicePreview({ amount }); } catch (e) { return R(e.message, { error: true }); }
    if (this.deps.invoiceApprove && !(await this.deps.invoiceApprove(p))) return R(this.f('Не отправил.', 'Не отправила.'));
    try {
      const r = await this.deps.sendInvoice({ amount });
      return R(`${this.f('Отправил', 'Отправила')} инвойс ${r.no} на ${p.sum} USD — ${r.to}.`);
    } catch (e) {
      return R('Инвойс не отправлен: ' + e.message, { error: true });
    }
  }

  // only: 'reminder' — только напоминания (обработчик команд выключен, но Claude недоступен или включена локальная модель)
  async handle(text, { only } = {}) {
    if (this.state && !this.pending) this.state = null;
    if (this.state) return this.continue(text);
    const rm = this.deps.reminders ? RI.parseReminder(text, new Date(this.now())) : null;
    if (rm) { const r = await this.reminder(rm, text); if (r) return r; }
    // «Отправь инвойс на тысячу» — модуль «Оплаты», без Claude (работает и при выключенном обработчике, как напоминания)
    const inv = this.deps.sendInvoice ? parseInvoice(text) : null;
    if (inv) return this.invoice(inv, text);
    // «Что нового по футболу?» — спорт на YouTube (модуль YouTube), тоже без Claude
    const sp = this.deps.sportDigest && !(this.deps.sportOff && this.deps.sportOff()) ? parseSportCmd(text) : null;
    if (sp) {
      try { return { reply: await this.deps.sportDigest(sp.sport), done: true, sport: true }; } catch (e) { return { reply: e.message, done: true, error: true, sport: true }; }
    }
    // «Мои отклики», «статус откликов» — модуль «Карьера», без Claude
    const jb = this.deps.jobs && !(this.deps.careerOff && this.deps.careerOff()) ? parseJobsCmd(text) : null;
    if (jb) {
      try { return { reply: await this.deps.jobs.show(), done: true, jobs: true }; } catch (e) { return { reply: e.message, done: true, error: true, jobs: true }; }
    }
    // «Что у меня по расписанию», «расписание на завтра» — без Claude
    const sc = this.deps.schedule ? parseScheduleCmd(text) : null;
    if (sc) {
      try { return { reply: await this.deps.schedule.show(sc.day), done: true, schedule: true }; } catch (e) { return { reply: e.message, done: true, error: true, schedule: true }; }
    }
    // «Устрой собеседование», «вопросы на собеседование» — модуль «Карьера», без Claude
    const iv = this.deps.interview && !(this.deps.careerOff && this.deps.careerOff()) ? parseInterview(text) : null;
    if (iv) {
      try { return { reply: await this.deps.interview[iv.action](), done: true, interview: true }; } catch (e) { return { reply: e.message, done: true, error: true, interview: true }; }
    }
    // «Видео на вечер», «отложи на вечер» (ссылка — из фразы или буфера обмена) — модуль YouTube, без Claude
    const ev = this.deps.evening && !(this.deps.sportOff && this.deps.sportOff()) ? parseEvening(text) : null;
    if (ev) {
      try { return { reply: await this.deps.evening[ev.action](ev.url), done: true, evening: true }; } catch (e) { return { reply: e.message, done: true, error: true, evening: true }; }
    }
    // «Посоветуй дораму», «я смотрю дораму …» — модуль «Дорамы», без Claude
    const dr = this.deps.dorama && !(this.deps.doramaOff && this.deps.doramaOff()) ? parseDorama(text) : null;
    if (dr) return this.doramaCmd(dr);
    // «Покажи карьеру», «что мне подтянуть», «обнови вакансии» — модуль «Карьера»
    const cr = this.deps.career && !(this.deps.careerOff && this.deps.careerOff()) ? parseCareer(text) : null;
    if (cr) {
      try { return { reply: await (cr.action === 'refresh' ? this.deps.career.refresh() : this.deps.career.show()), done: true, career: true }; } catch (e) { return { reply: e.message, done: true, error: true, career: true }; }
    }
    if (only === 'reminder') return null;
    const a = this.deps.runTool ? parseApp(text) : null;
    if (a) return this.runApp(a);
    // Список чатов Cliq запрашиваем, только если в фразе есть «клик» (он может идти по сети).
    const ws7 = words(text).slice(0, 7);
    if (this.deps.cliqChats && ws7.some((w) => CLIQ_WORD.test(w)) && ws7.some((w) => TG_VERB.test(w))) {
      if (this.deps.cliqOff && this.deps.cliqOff()) return { reply: 'Модуль Zoho Cliq не подключён. Его можно подключить в настройках: Модули → Шаблоны → Zoho Cliq → «Подключить».', done: true, error: true, tg: true, cliq: true };
      const chats = await this.deps.cliqChats();
      const q = parseTg(text, chats, { word: CLIQ_WORD, need: true });
      if (q) return this.startTg(q, 'cliq');
      // «Напиши в клик …», но чат не узнан — объясняем сами (а не отдаём модели: она начнёт рассказывать, что «не может»).
      if (!chats.length) return { reply: 'Не вижу чатов Cliq. Проверьте: Настройки → Модули → Zoho Cliq → «Загрузить чаты».', done: true, error: true, tg: true, cliq: true };
      const all = words(text); const k = all.findIndex((w) => CLIQ_WORD.test(w));
      const guess = all.slice(k + 1).filter((w) => !TG_SKIP.has(w)).slice(0, 2).join(' ');
      const like = chats.filter((c) => guess && words(c.name).some((w) => nameLike(w, guess.split(' ')[0]))).slice(0, 3).map((c) => c.name);
      return { reply: `Не нашла в Клике чат «${guess}».` + (like.length ? ` Похожие: ${like.join(', ')}.` : ` Чатов в списке: ${chats.length} — если нужного нет, нажмите «Загрузить чаты».`), done: true, error: true, tg: true, cliq: true };
    }
    const t = this.deps.tgChats ? parseTg(text, this.deps.tgChats()) : null;
    if (t) return this.startTg(t);
    // «Напиши в чат Виктория Максимова …» без слова «клик»: если такого чата нет в Телеграме, но он есть в Cliq — это Cliq.
    const q2 = this.deps.cliqCached ? parseTg(text, this.deps.cliqCached(), { word: CLIQ_WORD }) : null;
    if (q2) return this.startTg(q2, 'cliq');
    const p = parse(text);
    if (!p) return null;
    if (p.intent === 'send_email') return this.startEmail(p);
    return null;
  }

  // Открыть/закрыть программу или папку — теми же инструментами, что вызывает Claude.
  async runApp(a) {
    let name, input;
    if (a.kind === 'folder') { name = a.op === 'open' ? 'open_explorer' : 'close_folder'; input = { location: a.location }; }
    else if (a.kind === 'explorer') { name = a.op === 'open' ? 'open_explorer' : 'close_folder'; input = a.op === 'open' ? {} : { all: true }; }
    else { name = a.op === 'open' ? 'open_app' : 'close_app'; input = a.op === 'open' ? { target: a.target } : { name: a.proc }; }
    let result;
    try { result = String(await this.deps.runTool(name, input)); } catch (e) {
      return { reply: `Не получилось: ${e.message}`, done: true, error: true, tool: { name, input } };
    }
    if (/^Ошибка|не найден|не открыт|нет открыт|не запущен|не все|не удалось/i.test(result)) return { reply: result, done: true, tool: { name, input, result } };
    const what = a.label;
    const fem = /^(Панель|Папка)/.test(what) ? 'а' : '';
    const reply = a.kind === 'folder'
      ? `Папка «${what}» ${a.op === 'open' ? 'открыта' : 'закрыта'}.`
      : `${what} ${a.op === 'open' ? 'открыт' + fem : 'закрыт' + fem}.`;
    return { reply, done: true, action: true, tool: { name, input, result } };
  }

  // Telegram: чат назван голосом → текст → отправка сразу (без подтверждения).
  // Мессенджер: 'tg' — Telegram (отправка сразу), 'cliq' — Zoho Cliq (рабочий чат: окно подтверждения, если включено).
  startTg(t, kind = 'tg') {
    if (t.chats.length > 1) {
      this.state = { kind, step: 'tgpick', candidates: t.chats.slice(0, 4), text: t.text, tries: 0, until: this.now() + this.ttl };
      return { reply: 'В какой чат: ' + this.state.candidates.map((c, i) => `${i + 1}) ${tgName(c)}`).join(', ') + '?', tg: true };
    }
    this.state = { kind, step: '', chat: t.chats[0], text: t.text, tries: 0, until: this.now() + this.ttl };
    return this.tgNext();
  }
  async tgNext() {
    const s = this.state;
    s.until = this.now() + this.ttl;
    const where = s.kind === 'cliq' ? 'в Клик' : 'в Телеграм';
    if (!s.text) { s.step = 'tgtext'; return { reply: `Что написать ${where} — ${tgName(s.chat)}?`, tg: true }; }
    return this.tgSendNow();
  }
  async tgSendNow() {
    const s = this.state;
    this.state = null;
    const text = cap(s.text);
    const cliq = s.kind === 'cliq';
    const where = cliq ? 'в Клик' : 'в Телеграм';
    if (cliq && this.deps.cliqApprove && !(await this.deps.cliqApprove({ chat: tgName(s.chat), text }))) {
      return { reply: 'Хорошо, не отправляю.', done: true, cancelled: true, tg: true, cliq };
    }
    try {
      await (cliq ? this.deps.cliqSend : this.deps.tgSend)(s.chat.id, text);
    } catch (e) {
      return { reply: 'Сообщение не отправлено: ' + e.message, done: true, error: true, tg: true, cliq };
    }
    return { reply: `${this.f('Отправил', 'Отправила')} ${where} — ${tgName(s.chat)}: «${text}»`, done: true, sent: { chat: s.chat.id, text }, tg: true, cliq };
  }
  async tgContinue(text) {
    const s = this.state;
    const ws = words(text).join(' ');
    if (/^(отмена|отмени|стоп|не надо|не отправляй)$/.test(ws) || (s.step !== 'tgtext' && isNo(text))) {
      this.state = null; return { reply: 'Хорошо, не отправляю.', done: true, tg: true };
    }
    if (s.step === 'tgpick') {
      const ord = words(text).map((w) => ORD.findIndex((o) => w.startsWith(o))).find((i) => i >= 0);
      let c = ord != null && ord >= 0 ? s.candidates[ord] : null;
      if (!c) { const m = matchTgChat(words(text), 0, s.candidates); if (m && m.chats.length === 1) c = m.chats[0]; }
      if (!c) {
        if (++s.tries >= 2) { this.state = null; return { reply: `Не ${this.f('понял', 'поняла')}, в какой чат. Сообщение не отправлено.`, done: true, tg: true }; }
        return { reply: 'Скажите номер: первый, второй… или «отмена».', tg: true };
      }
      s.chat = c; s.tries = 0;
      return this.tgNext();
    }
    if (s.step === 'tgtext') {
      s.text = cleanBody(text);
      if (!s.text) return { reply: 'Что написать?', tg: true };
      return this.tgNext();
    }
    this.state = null;
    return null;
  }

  async startEmail(p) {
    if (this.deps.mailReady && !this.deps.mailReady()) {
      return { reply: 'Почта не настроена. Укажите адрес и пароль приложения в настройках, раздел «Почта».', done: true };
    }
    this.state = { step: '', to: null, candidates: [], text: p.text, tries: 0, until: this.now() + this.ttl };
    if (p.email) {
      this.state.to = { name: p.email, email: p.email };
      if (!p.text && p.cut && p.cut.length) this.state.text = splitFree(p, 0).text;
    } else if (p.recipient.length) {
      // Сколько первых слов — имя: самый длинный префикс, полностью совпавший с алиасом (до 3 слов), иначе 1.
      let k = 1;
      if (p.cut) {
        for (let n = Math.min(3, p.recipient.length); n >= 1; n--) {
          if (matchContacts(p.recipient.slice(0, n), this.deps.contacts(), true).length) { k = n; break; }
        }
      }
      const sp = splitFree(p, k);
      if (sp.text) this.state.text = sp.text;
      const r = await this.resolve(sp.recipient);
      if (r) return r;
    }
    return this.next();
  }

  // Ищем получателя: алиасы, потом переписка в Gmail.
  async resolve(recipient) {
    let found = matchContacts(recipient, this.deps.contacts());
    if (!found.length && this.deps.findContact) {
      try {
        found = (await this.deps.findContact(nameVariants(recipient[0]))) || [];
        if (found.length > 1 && found[0].count >= 3 * (found[1].count || 1)) found = [found[0]];
      } catch (e) { found = []; }
    }
    if (!found.length) {
      this.state = null;
      return { reply: `Не ${this.f('нашёл', 'нашла')} адрес для «${recipient.join(' ')}». Добавьте алиас в настройках («Почта» → «Алиасы») или назовите иначе.`, done: true };
    }
    if (found.length > 1) {
      this.state.step = 'pick';
      this.state.candidates = found.slice(0, 4);
      return { reply: 'Кому именно: ' + this.state.candidates.map((c, i) => `${i + 1}) ${displayName(c)} (${c.email})`).join(', ') + '?' };
    }
    this.state.to = found[0];
    return null;
  }

  async next() {
    const s = this.state;
    s.until = this.now() + this.ttl;
    if (!s.to) { s.step = 'to'; return { reply: 'Кому отправить письмо?' }; }
    if (!s.text) { s.step = 'text'; return { reply: `Что написать — ${displayName(s.to)}?` }; }
    // «Отправь письмо» — уже утверждение: отправляем сразу. Подтверждение — только если включено (deps.confirm).
    if (!(this.deps.confirm && this.deps.confirm())) return this.sendNow();
    s.step = 'confirm';
    return { reply: `Отправить письмо — ${displayName(s.to)} (${s.to.email}): «${cap(s.text)}»? Да или нет?` };
  }

  async sendNow() {
    const s = this.state;
    this.state = null;
    let body = cap(s.text), subject = subjectOf(body), composed = false;
    // Локальная LLM оформляет письмо: исправляет ошибки распознавания, пунктуацию, или пишет письмо по просьбе («пригласи её на чай»).
    if (this.deps.compose) {
      try {
        const c = await this.deps.compose({ text: s.text, toName: displayName(s.to) });
        if (c && c.body) { body = c.body; subject = c.subject || subjectOf(body); composed = true; }
      } catch (_) { /* не вышло — отправляем как продиктовано */ }
    }
    // Окно «Отправить письмо?» с черновиком (если включено).
    if (this.deps.approve) {
      const ok = await this.deps.approve({ to: s.to.email, name: displayName(s.to), subject, text: body, composed });
      if (!ok) return { reply: 'Хорошо, не отправляю.', done: true, cancelled: true };
    }
    try {
      await this.deps.sendEmail({ to: s.to.email, subject, text: body });
    } catch (e) {
      return { reply: 'Письмо не отправлено: ' + e.message, done: true, error: true };
    }
    return { reply: `${this.f('Отправил', 'Отправила')} письмо — ${displayName(s.to)} (${s.to.email}): «${body}»`, done: true, sent: { to: s.to.email, text: body, subject, composed } };
  }

  // ---------- Напоминания (без Claude) ----------
  // deps.reminders — { active() }, deps.daily — { list() }, deps.runTool(name, input) — те же инструменты, что у Claude
  // (add_reminder, cancel_reminder, scheduled_reminder), deps.llm(prompt) → ответ локальной модели (или нет),
  // deps.claude() — есть ли Claude, deps.lastReminder() — последнее сработавшее (для «напомни ещё раз через 10 минут»).
  async reminder(rm, text) {
    if (rm.op === 'list') return this.remList();
    if (rm.op === 'cancel') return this.remCancel(rm);
    if (!rm.text && rm.again && this.deps.lastReminder) {
      const last = this.deps.lastReminder();
      if (last) { rm.text = last.text; rm.speech = last.speech; }
    }
    if (rm.snooze && !rm.text) return null; // «отложи …», а напоминаний не было — не наше
    if (!rm.at && rm.timeish) {
      const l = await this.remAskLlm(text);
      if (l && l.at) {
        rm.at = l.at;
        // суть от модели — если она не выдумала новых слов (иначе — то, что осталось после разбора)
        const src = words(text).map((w) => w.slice(0, 4));
        if (l.text && words(l.text).every((w) => src.includes(w.slice(0, 4)))) rm.text = l.text;
      }
      else if (!this.deps.llm && this.deps.claude && this.deps.claude()) return null; // разберётся Claude
    }
    this.state = { kind: 'rem', step: '', rm, tries: 0, until: this.now() + this.ttl };
    return this.remNext();
  }
  async remAskLlm(text) {
    if (!this.deps.llm) return null;
    try { return RI.parseLlm(await this.deps.llm(RI.llmPrompt(text, new Date(this.now()))), new Date(this.now())); } catch (_) { return null; }
  }
  async remNext() {
    const s = this.state, rm = s.rm;
    s.until = this.now() + this.ttl;
    if (!rm.at) { s.step = 'when'; return { reply: rm.text ? `Когда напомнить — ${rm.text}?` : 'Когда напомнить? Например: через 20 минут или завтра в 9.', reminder: true }; }
    if (!rm.text) { s.step = 'what'; return { reply: 'О чём напомнить?', reminder: true }; }
    this.state = null;
    const at = new Date(rm.at), now = new Date(this.now());
    const pad = (n) => String(n).padStart(2, '0');
    const hm = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
    const what = rm.text.replace(/[.!?]+$/, '');
    const call = async (name, input, reply) => {
      try { await this.deps.runTool(name, input); } catch (e) { return { reply: 'Напоминание не поставлено: ' + e.message, done: true, error: true, reminder: true }; }
      return { reply, done: true, reminder: true, action: true };
    };
    if (rm.daily) {
      const name = RI.cap(what);
      const have = this.deps.daily ? this.deps.daily.list().find((x) => x.name.toLowerCase() === name.toLowerCase()) : null;
      return call('scheduled_reminder', have ? { action: 'update', name: have.name, time: hm, on: true } : { action: 'add', name, time: hm },
        `Хорошо, каждый день в ${at.getHours()}:${pad(at.getMinutes())} напомню: ${what}.`);
    }
    const input = { text: what, speech: rm.speech || RI.speechOf(what), repeat: rm.repeat || 'none' };
    if (rm.inMinutes != null) input.in_minutes = rm.inMinutes; else input.at = RI.localIso(at);
    const when = rm.repeat === 'weekdays' ? `по будням в ${at.getHours()}:${pad(at.getMinutes())}`
      : rm.repeat === 'weekly' ? `каждую неделю, ${RI.sayWhen(at, now)}`
        : rm.inMinutes != null ? RI.sayIn(rm.inMinutes) : RI.sayWhen(at, now);
    return call('add_reminder', input, `Хорошо, ${when} напомню: ${what}.`);
  }
  async remContinue(text) {
    const s = this.state, rm = s.rm;
    const ws = words(text).join(' ');
    if (/^(отмена|отмени|стоп|не надо|ничего|забудь|не нужно)$/.test(ws) || isNo(text)) { this.state = null; return { reply: 'Хорошо, не ставлю.', done: true, reminder: true }; }
    if (s.step === 'when') {
      const t = RI.tokens(text);
      const pt = RI.parseTime(t, new Date(this.now()));
      if (pt.at) {
        rm.at = pt.at; rm.inMinutes = pt.inMinutes;
        if (pt.repeat !== 'none') rm.repeat = pt.repeat;
        if (pt.daily) rm.daily = true;
      } else {
        const l = pt.timeish ? await this.remAskLlm(`напомни ${rm.text || ''} ${text}`) : null;
        if (l && l.at) rm.at = l.at;
        else if (++s.tries >= 2) { this.state = null; return { reply: `Не ${this.f('понял', 'поняла')} время. Напоминание не поставлено.`, done: true, reminder: true }; }
        else return { reply: 'Скажите время: например, через 20 минут или в 15:30.', reminder: true };
      }
      return this.remNext();
    }
    if (s.step === 'what') {
      rm.text = cleanBody(text).replace(/^(о|об|про|что|чтобы)\s+/i, '').trim();
      if (!rm.text) return { reply: 'О чём напомнить?', reminder: true };
      return this.remNext();
    }
    this.state = null;
    return null;
  }
  remList() {
    const one = this.deps.reminders.active();
    const day = this.deps.daily ? this.deps.daily.list().filter((x) => x.on) : [];
    if (!one.length && !day.length) return { reply: 'Напоминаний нет.', done: true, reminder: true };
    const now = new Date(this.now());
    const rep = { weekdays: ', по будням', weekly: ', каждую неделю', daily: ', каждый день' };
    const parts = [];
    if (one.length) parts.push(one.slice(0, 8).map((j) => `${RI.sayWhen(j.at, now)}${rep[j.repeat] || ''} — ${j.text}`).join('; '));
    if (day.length) parts.push('каждый день: ' + day.slice(0, 8).map((x) => `${x.time.replace(/^0/, '')} — ${x.name}`).join('; '));
    return { reply: 'Напоминания: ' + parts.join('. ') + '.', done: true, reminder: true };
  }
  async remCancel(rm) {
    const one = this.deps.reminders.active();
    const day = this.deps.daily ? this.deps.daily.list() : [];
    const stems = words(rm.query).filter((w) => w.length >= 3).map((w) => w.slice(0, Math.max(3, Math.min(5, w.length - 1))));
    const hit = (t) => { const tw = words(t); return stems.length && stems.every((st) => tw.some((w) => w.startsWith(st))); };
    let a = stems.length ? one.filter((j) => hit(j.text)) : (rm.all ? one : one.length === 1 ? one : []);
    const d = stems.length ? day.filter((x) => hit(x.name)) : [];
    if (!a.length && !d.length) {
      if (!stems.length && one.length > 1) return { reply: 'Какое напоминание отменить? ' + this.remList().reply, done: true, reminder: true };
      return { reply: `Не ${this.f('нашёл', 'нашла')} такого напоминания.`, done: true, reminder: true };
    }
    if (a.length + d.length > 1 && !rm.all) {
      return { reply: 'Подходит несколько: ' + [...a.map((j) => j.text), ...d.map((x) => x.name)].join(', ') + '. Скажите точнее.', done: true, reminder: true };
    }
    try {
      for (const j of a) await this.deps.runTool('cancel_reminder', { id: j.id });
      for (const x of d) await this.deps.runTool('scheduled_reminder', { action: 'remove', name: x.name });
    } catch (e) { return { reply: 'Не получилось отменить: ' + e.message, done: true, error: true, reminder: true }; }
    const names = [...a.map((j) => j.text), ...d.map((x) => x.name)];
    return { reply: names.length === 1 ? `Напоминание «${names[0]}» отменено.` : `Отменено напоминаний: ${names.length}.`, done: true, reminder: true, action: true };
  }

  async continue(text) {
    const s = this.state;
    if (s.kind === 'tg' || s.kind === 'cliq') return this.tgContinue(text);
    if (s.kind === 'rem') return this.remContinue(text);
    if (isNo(text) && s.step !== 'text') { this.state = null; return { reply: 'Хорошо, не отправляю.', done: true }; }
    if (/^(отмена|отмени|стоп)$/.test(words(text).join(' '))) { this.state = null; return { reply: 'Хорошо, отменено.', done: true }; }
    if (s.step === 'to') {
      const ws = words(text).filter((w) => !DICT.intents[0].skip.includes(w));
      const mail = ws.find((w) => EMAIL_RE.test(w));
      if (mail) s.to = { name: mail, email: mail };
      else {
        const r = await this.resolve(ws.slice(0, 3));
        if (r) return r;
      }
      return this.next();
    }
    if (s.step === 'pick') {
      const c = pickCandidate(text, s.candidates);
      if (!c) {
        if (++s.tries >= 2) { this.state = null; return { reply: 'Не поняла, кому. Письмо не отправлено.'.replace('поняла', this.f('понял', 'поняла')), done: true }; }
        return { reply: 'Скажите номер: первый, второй… или «отмена».' };
      }
      s.to = c; s.tries = 0;
      return this.next();
    }
    if (s.step === 'text') {
      if (/^(отмена|отмени|стоп|не надо)$/.test(words(text).join(' '))) { this.state = null; return { reply: 'Хорошо, не отправляю.', done: true }; }
      s.text = cleanBody(text);
      if (!s.text) return { reply: 'Что написать?' };
      return this.next();
    }
    if (s.step === 'confirm') {
      if (isYes(text)) return this.sendNow();
      if (++s.tries >= 2) { this.state = null; return { reply: 'Не услышала ответа. Письмо не отправлено.'.replace('услышала', this.f('услышал', 'услышала')), done: true }; }
      return { reply: 'Отправить? Скажите «да» или «нет».' };
    }
    this.state = null;
    return null;
  }
}

module.exports = { CLIQ_WORD, nameLike, parseApp, parseTg, cleanBody, parse, splitFree, nameVariants, words, nameStem, sameName, matchContacts, subjectOf, isYes, isNo, IntentHandler };
