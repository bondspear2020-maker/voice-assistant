'use strict';
// Доработки программы голосом: «Доработка: добавь …».
// Задача уходит письмом самому себе (тема «[VoiceAssistant] Доработка VA-…»). Раз в час её забирает Claude
// (запланированная задача в claude.ai): дорабатывает код в репозитории GitHub, проверяет и выпускает версию —
// программа обновляется сама. Статусы задач Claude пишет в файл dev/requests.json ветки release.
const fs = require('fs');

const SUBJECT = '[VoiceAssistant] Доработка';
const STATUS_TEXT = { sent: 'отправлено', working: 'в работе', done: 'готово', declined: 'отклонено', question: 'нужен ответ', failed: 'не получилось' };

function newId(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `VA-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

class DevRequests {
  constructor(file) { this.file = file; this.items = this._load(); }
  _load() { try { const j = JSON.parse(fs.readFileSync(this.file, 'utf8')); return Array.isArray(j) ? j : []; } catch (_) { return []; } }
  _save() { try { fs.writeFileSync(this.file, JSON.stringify(this.items, null, 2)); } catch (e) { console.log('devrequests: ' + e.message); } }
  list() { return this.items.slice().sort((a, b) => b.at - a.at); }
  get(id) { return this.items.find((x) => x.id === id) || null; }

  // Письмо-задача. Возвращает { id, subject, text } для отправки.
  compose(text, version, now = new Date()) {
    const t = String(text || '').trim();
    if (t.length < 5) throw new Error('Опишите доработку подробнее.');
    const id = newId(now);
    const short = t.replace(/\s+/g, ' ').slice(0, 60) + (t.length > 60 ? '…' : '');
    return {
      id,
      subject: `${SUBJECT} ${id}: ${short}`,
      text: [`VA-REQUEST: ${id}`, `Версия программы: ${version}`, `Отправлено: ${now.toISOString()}`, '', 'Задача:', t, '',
        '— Отправлено голосовым помощником. Это задача для доработки программы (репозиторий bondspear2020-maker/voice-assistant).'].join('\n')
    };
  }
  add(id, text, version, extra = {}) {
    this.items.push({ id, text: String(text).trim(), version, at: Date.now(), status: 'sent', ...extra });
    this._save();
  }
  // Текст для мгновенного запуска разработчика (routine API): номер задачи, версия, сама задача.
  routineText(id, text, version) {
    return [`VA-REQUEST: ${id}`, `Версия программы: ${version}`, '', 'Задача от владельца (голосом):', String(text).trim()].join('\n');
  }

  // Статусы из репозитория (dev/requests.json): { "VA-…": { status, version, note } }.
  // Возвращает изменившиеся задачи — о них стоит сказать.
  applyStatuses(map) {
    const changed = [];
    if (!map || typeof map !== 'object') return changed;
    for (const it of this.items) {
      const s = map[it.id];
      if (!s || !STATUS_TEXT[s.status]) continue;
      const note = String(s.note || '').slice(0, 500), version = s.version ? String(s.version) : it.doneIn || '';
      if (s.status !== it.status || note !== (it.note || '')) {
        it.status = s.status; it.note = note; if (version) it.doneIn = version; it.updatedAt = Date.now();
        changed.push({ ...it });
      }
    }
    if (changed.length) this._save();
    return changed;
  }
}

// Адрес запуска разработчика (Claude Code routine с API-триггером) и его токен.
const ROUTINE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9_-]+\/fire$/;
const ROUTINE_TOKEN = /^sk-ant-oat01-[A-Za-z0-9_-]{20,}$/;
// Запустить разработчика сейчас. Возвращает { ok, sessionUrl } или бросает понятную ошибку.
async function fireRoutine(url, token, text, fetchImpl = fetch) {
  if (!ROUTINE_URL.test(url || '')) throw new Error('адрес разработчика не похож на https://api.anthropic.com/v1/claude_code/routines/trig_…/fire');
  if (!ROUTINE_TOKEN.test(token || '')) throw new Error('токен разработчика должен начинаться с sk-ant-oat01-');
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'experimental-cc-routine-2026-04-01', 'content-type': 'application/json' },
      body: JSON.stringify({ text: String(text).slice(0, 60000) }),
      signal: AbortSignal.timeout(30000)
    });
  } catch (e) { throw new Error('нет связи с Claude: ' + (e.cause && e.cause.code ? e.cause.code : e.message)); }
  let j = {};
  try { j = await res.json(); } catch (_) {}
  if (res.ok) return { ok: true, sessionUrl: j.claude_code_session_url || '', sessionId: j.claude_code_session_id || '' };
  const why = { 400: 'запрос не принят (разработчик на паузе?)', 401: 'токен не подходит', 403: 'нет доступа (нужна подписка Pro/Max с Claude Code)', 404: 'разработчик (routine) не найден', 429: 'слишком много запусков за час — попробую письмом' }[res.status];
  const err = new Error(why || ('Claude ответил ' + res.status + (j.error && j.error.message ? ': ' + j.error.message : '')));
  err.status = res.status;
  throw err;
}

module.exports = { DevRequests, SUBJECT, STATUS_TEXT, newId, fireRoutine, ROUTINE_URL, ROUTINE_TOKEN };
