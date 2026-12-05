// Заметки о развитии приложения: цели, идеи, решения пользователя.
// Пополняются из разговора (инструмент ideas_save) и вручную; по просьбе собираются в готовый промпт для разработки.
const fs = require('fs');
const crypto = require('crypto');

const KINDS = { goal: 'Цель', idea: 'Идея', decision: 'Решение', problem: 'Проблема' };

class Ideas {
  constructor(file) {
    this.file = file;
    try { this.items = JSON.parse(fs.readFileSync(file, 'utf8')).items || []; } catch (_) { this.items = []; }
  }

  _save() { try { fs.writeFileSync(this.file, JSON.stringify({ items: this.items }, null, 2)); } catch (_) {} }

  list() { return this.items.slice(); }

  add(text, kind = 'idea') {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (t.length < 3) throw new Error('Пустая заметка.');
    const dup = this.items.find((x) => x.text.toLowerCase() === t.toLowerCase());
    if (dup) return { ...dup, existed: true };
    const it = { id: crypto.randomBytes(3).toString('hex'), kind: KINDS[kind] ? kind : 'idea', text: t.slice(0, 1000), at: new Date().toISOString() };
    this.items.push(it);
    this._save();
    return it;
  }

  remove(id) {
    const i = this.items.findIndex((x) => x.id === String(id));
    if (i < 0) return null;
    const [r] = this.items.splice(i, 1);
    this._save();
    return r;
  }

  clear() { this.items = []; this._save(); }

  // Промпт для разработки следующей версии (вставить в чат с Claude вместе с архивом программы).
  toPrompt(version = '') {
    const by = (k) => this.items.filter((x) => x.kind === k);
    const sec = (k, title) => { const l = by(k); return l.length ? `${title}:\n${l.map((x) => '- ' + x.text).join('\n')}\n` : ''; };
    if (!this.items.length) return '';
    return [
      `Доработай мой голосовой помощник для Windows (Electron, «VoiceAssistant»${version ? ', текущая версия ' + version : ''}). Архив текущей версии приложу.`,
      '',
      sec('goal', 'Цель приложения'),
      sec('problem', 'Что сейчас мешает'),
      sec('decision', 'Уже решено'),
      sec('idea', 'Идеи для следующих обновлений'),
      'Что нужно: оцени идеи, предложи порядок, уточни у меня неясное, затем реализуй выбранное, обнови вкладку «Версии» и пришли новый архив.'
    ].filter((x) => x !== '').join('\n').replace(/\n{3,}/g, '\n\n');
  }
}

module.exports = { Ideas, KINDS };
