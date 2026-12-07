// Локальный кэш команд: запрос → ответ. Два вида записей:
//  - действие: «открой проводник» → какие инструменты вызвать + ответ («Проводник открыт»);
//  - ответ: «как называется эта модель» → текст ответа локальной модели (Qwen) или Claude без инструментов.
// Повтор той же фразы исполняется без моделей, а озвучка ответа берётся из кэша озвучки — без ElevenLabs.
// Неповторённые записи (ошибки распознавания, разовые вопросы) удаляются через N дней (prune).
// Первый раз команду разбирает Claude, результат сохраняется; дальше та же фраза исполняется локально,
// без запроса к Claude (платим только за озвучку, если она включена).
//
// Безопасность важнее экономии:
// - совпадение только ТОЧНОЕ после нормализации (регистр, ё, знаки препинания, «пожалуйста»).
//   Никакого нечёткого поиска: «открой хром» и «закрой хром» отличаются одной буквой;
// - кэшируются только запросы, где все действия — из белого списка простых и повторяемых;
// - не кэшируются фразы с отсылками к прошлому разговору («закрой его», «открой это»).
const fs = require('fs');

// Действия, которые можно повторять из кэша.
const REPLAYABLE = new Set(['open_explorer', 'open_app', 'open_url', 'close_app', 'close_folder', 'set_voice_volume', 'set_system_volume']);
// Вспомогательные «посмотреть» — Claude вызывает их, чтобы выбрать действие; при повторе не нужны.
const HELPERS = new Set(['list_windows']);
const MAX_ENTRIES = 1000;
const MAX_ANSWER = 800;
// Ответ зависит от времени или свежих данных — такой текстовый ответ не запоминаем («который час», «погода завтра»).
const VOLATILE = /(врем|час(?:а|ов)?(?![а-яё])|сегодня|завтра|вчера|сейчас|дат[аеуы]|числ|недел|месяц|год[ау]?(?![а-яё])|погод|температур|прогноз|курс|новост|цен[аыу]|стоит|последн|свеж|недавн)/u;

const FILLERS = /(?<![\p{L}\p{N}])(пожалуйста|плиз|please|будь добра?|ну-ка|ну ка|давай)(?![\p{L}\p{N}])/gu;
// Слова-отсылки: смысл команды зависит от предыдущего разговора — такие не кэшируем.
const DEICTIC = /(^|\s)(его|её|ее|их|него|неё|нее|это|этот|эту|эти|этого|этой|там|туда|тот|ту|те|того|той|оттуда|ещё|еще|снова|опять|обратно|предыдущ\S*|последн\S*|it|this|that|them)(\s|$)/u;

// Команда-действие («открой …», «закрой …», «напомни …»): локальная модель такие не выполняет — только Claude
// или продвинутый обработчик. Её ответ на такое — выдумка («Проводник открыт», а ничего не открылось).
const COMMAND = /^(?:(?:слушай|ну|а|так|эй|алиса|помощник)\s+)?(откр|закр|запуст|включ|выключ|выруб|удал|напомн|напомин|найд|покаж|отправ|перешл|ответь|постав|установ|скача|перейд|смени|переключ|сверн|разверн|сохран|созда|запиш|прочит|провер|очист|останов|убав|прибав|сделай\s+(громче|тише)|позвон|скинь|пошли|добав|убери|отмен|скопир|вставь|переимен|перемест|распечат|выдел|запомн|забудь)/u;
const ACTION_CLAIM = /(открыт|закрыт|запущен|включен|выключен|удален|удалён|отправлен|выполнен|сохранен|сохранён|установлен|напомню)/iu;
// «Напомни, кто написал …» — вопрос на знания, а не команда (на него отвечает и локальная модель).
const RECALL_Q = /^(?:(?:слушай|ну|а|так|эй|помощник)\s+)?напомни(?:\s+(?:мне|нам))?\s+(кто|как|где|какой|какая|какое|какие|сколько|почему|зачем|куда|откуда|чей|чья)\s/u;
const isCommand = (text) => { const n = normalize(text); return COMMAND.test(n) && !RECALL_Q.test(n + ' '); };

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(FILLERS, ' ')
    .replace(/[.,!?;:«»"'()\[\]…—–-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

class CommandCache {
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.entries = j && typeof j === 'object' && !Array.isArray(j) ? j : {};
    } catch (_) { this.entries = {}; }
    // Ответы локальной модели на команды-действия — выдумка: удаляем (могли попасть в кэш в 1.71.0).
    let bad = 0;
    for (const [k, e] of Object.entries(this.entries)) {
      if (String(e.source || '').startsWith('qwen') && (isCommand(e.text) || ACTION_CLAIM.test(e.answer || ''))) { delete this.entries[k]; bad++; }
    }
    if (bad) this._save();
  }

  // Удалить записи, которые ни разу не повторились за days дней. → сколько удалено.
  prune(days) {
    if (!days || days <= 0) return 0;
    const edge = this.now() - days * 86400000;
    let n = 0;
    for (const [k, e] of Object.entries(this.entries)) {
      if (!(e.hits > 0) && Date.parse(e.created || 0) < edge) { delete this.entries[k]; n++; }
    }
    if (n) this._save();
    return n;
  }

  _save() {
    const keys = Object.keys(this.entries);
    if (keys.length > MAX_ENTRIES) { // выкидываем давно не использованные
      keys.sort((a, b) => (this.entries[a].lastUsed || '').localeCompare(this.entries[b].lastUsed || ''));
      for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete this.entries[k];
    }
    try { fs.writeFileSync(this.file, JSON.stringify(this.entries, null, 2)); } catch (_) {}
  }

  static cacheableText(text) {
    const n = normalize(text);
    return !!n && n.length <= 120 && !DEICTIC.test(n);
  }

  lookup(text, gender) {
    const key = normalize(text);
    const e = this.entries[key];
    if (!e || e.gender !== gender) return null; // ответ «открыл/открыла» зависит от пола помощника
    return { key, ...e };
  }

  markHit(key) {
    const e = this.entries[key];
    if (!e) return;
    e.hits = (e.hits || 0) + 1;
    e.lastUsed = new Date(this.now()).toISOString();
    this._save();
  }

  static answerCacheable(text, answer) {
    const n = normalize(text);
    return CommandCache.cacheableText(text) && !VOLATILE.test(n) && !!answer && answer.trim().length > 0 && answer.trim().length <= MAX_ANSWER;
  }

  // Ответ без действий (локальная модель или Claude без инструментов). source: 'qwen:…' | 'claude'.
  // speech: 'sentences' — ответ озвучивался по предложениям (так же его и повторяем — озвучка возьмётся из кэша).
  rememberAnswer(text, { answer, gender, source, speech = 'whole', untrusted }) {
    if (untrusted || !CommandCache.answerCacheable(text, answer)) return false;
    if (String(source || '').startsWith('qwen') && (isCommand(text) || ACTION_CLAIM.test(answer))) return false;
    const key = normalize(text);
    const old = this.entries[key];
    const t = new Date(this.now()).toISOString();
    this.entries[key] = {
      text: String(text).trim(), actions: [], answer: answer.trim(), gender, source, speech,
      hits: old ? old.hits || 0 : 0, created: old ? old.created : t, lastUsed: t
    };
    this._save();
    return true;
  }

  // calls: [{ name, input, isError, confirmed }] — все вызовы инструментов за запрос.
  // Возвращает true, если запрос сохранён.
  remember(text, { calls, answer, gender, untrusted }) {
    if (untrusted || !CommandCache.cacheableText(text) || !answer || !answer.trim()) return false;
    const actions = calls.filter((c) => !HELPERS.has(c.name));
    if (!calls.length) return this.rememberAnswer(text, { answer, gender, source: 'claude', untrusted }); // просто ответ
    if (!actions.length) return false;
    if (calls.some((c) => c.isError || c.confirmed)) return false; // ошибки и подтверждения — не кэшируем
    if (!actions.every((c) => REPLAYABLE.has(c.name))) return false;
    if (actions.some((c) => c.name === 'close_app' && c.input && c.input.force)) return false;
    if (actions.some((c) => c.name === 'close_app' && c.input && c.input.pid)) return false; // PID каждый раз другой
    const key = normalize(text);
    this.entries[key] = {
      text: String(text).trim(),
      actions: actions.map((c) => ({ name: c.name, input: c.input || {} })),
      answer: answer.trim(),
      gender,
      source: 'claude',
      hits: 0,
      created: new Date(this.now()).toISOString(),
      lastUsed: new Date(this.now()).toISOString()
    };
    this._save();
    return true;
  }

  list() {
    return Object.entries(this.entries)
      .map(([key, e]) => ({ key, text: e.text, actions: (e.actions || []).map((a) => a.name).join(', '), answer: e.answer, hits: e.hits || 0,
        source: e.source || 'claude', created: e.created, lastUsed: e.lastUsed }))
      .sort((a, b) => (b.lastUsed || '').localeCompare(a.lastUsed || ''));
  }

  remove(key) { delete this.entries[key]; this._save(); }
  clear() { this.entries = {}; this._save(); }
}

module.exports = { CommandCache, normalize, isCommand, REPLAYABLE };
