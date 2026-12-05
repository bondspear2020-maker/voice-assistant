// Локальный кэш команд: «открой проводник» -> какие инструменты вызвать и что ответить.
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
const MAX_ENTRIES = 300;

const FILLERS = /(?<![\p{L}\p{N}])(пожалуйста|плиз|please|будь добра?|ну-ка|ну ка|давай)(?![\p{L}\p{N}])/gu;
// Слова-отсылки: смысл команды зависит от предыдущего разговора — такие не кэшируем.
const DEICTIC = /(^|\s)(его|её|ее|их|него|неё|нее|это|этот|эту|эти|этого|этой|там|туда|тот|ту|те|того|той|оттуда|ещё|еще|снова|опять|обратно|предыдущ\S*|последн\S*|it|this|that|them)(\s|$)/u;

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
  constructor(file) {
    this.file = file;
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.entries = j && typeof j === 'object' && !Array.isArray(j) ? j : {};
    } catch (_) { this.entries = {}; }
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
    e.lastUsed = new Date().toISOString();
    this._save();
  }

  // calls: [{ name, input, isError, confirmed }] — все вызовы инструментов за запрос.
  // Возвращает true, если запрос сохранён.
  remember(text, { calls, answer, gender, untrusted }) {
    if (untrusted || !CommandCache.cacheableText(text) || !answer || !answer.trim()) return false;
    const actions = calls.filter((c) => !HELPERS.has(c.name));
    if (!actions.length) return false; // ответ без действий («который час») не кэшируем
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
      hits: 0,
      created: new Date().toISOString(),
      lastUsed: new Date().toISOString()
    };
    this._save();
    return true;
  }

  list() {
    return Object.entries(this.entries)
      .map(([key, e]) => ({ key, text: e.text, actions: e.actions.map((a) => a.name).join(', '), answer: e.answer, hits: e.hits || 0, lastUsed: e.lastUsed }))
      .sort((a, b) => (b.lastUsed || '').localeCompare(a.lastUsed || ''));
  }

  remove(key) { delete this.entries[key]; this._save(); }
  clear() { this.entries = {}; this._save(); }
}

module.exports = { CommandCache, normalize, REPLAYABLE };
