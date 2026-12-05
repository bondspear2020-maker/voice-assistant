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
  add(id, text, version) {
    this.items.push({ id, text: String(text).trim(), version, at: Date.now(), status: 'sent' });
    this._save();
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

module.exports = { DevRequests, SUBJECT, STATUS_TEXT, newId };
