// Кэш озвучки: одна и та же фраза («Открыл проводник») тем же голосом и той же моделью
// синтезируется в ElevenLabs один раз, дальше mp3 берётся с диска — без расхода символов.
// Ключ — точный текст + ID голоса + модель (сменили голос — фраза озвучится заново).
// Громкость в ключ не входит: она применяется при проигрывании.
// Файлы: <userData>/tts-cache/<hash>.mp3 + index.json. Старые записи вытесняются (LRU).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_TEXT = 300; // длинные ответы почти не повторяются — не кэшируем
const MAX_ENTRIES = 400;
const MAX_BYTES = 80 * 1024 * 1024;

const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();

class TtsCache {
  constructor(dir) {
    this.dir = dir;
    this.indexFile = path.join(dir, 'index.json');
    try { this.index = JSON.parse(fs.readFileSync(this.indexFile, 'utf8')) || {}; } catch (_) { this.index = {}; }
  }

  static cacheable(text) {
    const t = clean(text);
    return t.length > 0 && t.length <= MAX_TEXT;
  }

  key(text, voiceId, model) {
    return crypto.createHash('sha1').update(`${voiceId}\u0000${model}\u0000${clean(text)}`).digest('hex').slice(0, 20);
  }

  _save() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.indexFile, JSON.stringify(this.index, null, 1));
    } catch (_) {}
  }

  get(text, voiceId, model) {
    const k = this.key(text, voiceId, model);
    const e = this.index[k];
    if (!e) return null;
    try {
      const buf = fs.readFileSync(path.join(this.dir, k + '.mp3'));
      e.hits = (e.hits || 0) + 1;
      e.lastUsed = Date.now();
      this._save();
      return buf;
    } catch (_) {
      delete this.index[k]; // файл пропал — забываем запись
      this._save();
      return null;
    }
  }

  put(text, voiceId, model, buf) {
    if (!buf || !buf.length || !TtsCache.cacheable(text)) return;
    const k = this.key(text, voiceId, model);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(path.join(this.dir, k + '.mp3'), buf);
    } catch (_) { return; }
    this.index[k] = { text: clean(text), voiceId, model, bytes: buf.length, hits: 0, created: Date.now(), lastUsed: Date.now() };
    this._evict();
    this._save();
  }

  _evict() {
    const list = Object.entries(this.index).sort((a, b) => (a[1].lastUsed || 0) - (b[1].lastUsed || 0));
    let bytes = list.reduce((s, [, e]) => s + (e.bytes || 0), 0);
    while (list.length && (list.length > MAX_ENTRIES || bytes > MAX_BYTES)) {
      const [k, e] = list.shift();
      bytes -= e.bytes || 0;
      this._removeFile(k);
      delete this.index[k];
    }
  }

  _removeFile(k) { try { fs.rmSync(path.join(this.dir, k + '.mp3'), { force: true }); } catch (_) {} }

  remove(k) {
    if (!this.index[k]) return false;
    this._removeFile(k);
    delete this.index[k];
    this._save();
    return true;
  }

  clear() {
    for (const k of Object.keys(this.index)) this._removeFile(k);
    this.index = {};
    this._save();
  }

  list() {
    return Object.entries(this.index)
      .map(([key, e]) => ({ key, text: e.text, hits: e.hits || 0, bytes: e.bytes || 0, lastUsed: e.lastUsed || 0 }))
      .sort((a, b) => b.lastUsed - a.lastUsed);
  }

  stats() {
    const l = Object.values(this.index);
    return {
      count: l.length,
      bytes: l.reduce((s, e) => s + (e.bytes || 0), 0),
      savedChars: l.reduce((s, e) => s + (e.hits || 0) * (e.text || '').length, 0),
      savedPlays: l.reduce((s, e) => s + (e.hits || 0), 0)
    };
  }
}

module.exports = { TtsCache, MAX_TEXT };
