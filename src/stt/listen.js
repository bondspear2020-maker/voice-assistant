// «Прослушивание»: непрерывное распознавание разговора через ElevenLabs Scribe v3 Live (WebSocket).
// Отличие от scribe.js: там одна фраза от нажатия до отпускания, здесь — поток на весь разговор:
// паузы между фразами находит сам сервер (commit_strategy=vad), а при обрыве связи мы подключаемся заново.
// Каждый голос (собеседник / вы) — отдельное соединение, поэтому видно, кто говорит.
const WebSocket = require('ws');
const { ERRORS } = require('./scribe');
const { INSTRUCTION, needsTranslation, isTranslated } = require('./translate');

const BASE = () => process.env.VA_STT_WS_URL || 'wss://api.elevenlabs.io';
const MODEL = 'scribe_v3_live';
const MODEL_OLD = 'scribe_v2_realtime'; // если v3 для ключа недоступна
const RATE = 16000;
const QUEUE_MAX = RATE * 2 * 30; // без связи храним последние 30 секунд звука
const LONG_MS = 15000; // говорят без паузы дольше — фиксируем сами, чтобы текст не копился
const RETRY_MS = [500, 1000, 2000, 4000, 8000];
// Повторять бесполезно: нужно действие человека.
const EDIT_WAIT_MS = 7000; // столько ждём перевод от ElevenLabs, потом — запасной
const FATAL = new Set(['auth_error', 'quota_exceeded', 'unaccepted_terms']);

function buildUrl({ model = MODEL, keyterms = [], edit = '' } = {}) {
  const p = new URLSearchParams({ model_id: model, audio_format: 'pcm_16000', commit_strategy: 'vad', vad_silence_threshold_secs: '0.7' });
  for (const t of keyterms) p.append('keyterms', t);
  if (edit) p.append('transcript_edit', edit); // +30% к цене распознавания
  return `${BASE()}/v1/speech-to-text/realtime?${p}`;
}

const msg = (buf, commit) => JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: buf ? buf.toString('base64') : '', commit: !!commit, sample_rate: RATE });

class LiveStream {
  // o: { apiKey, keyterms, edit, onPartial(text), onFinal(text) -> id, onEdited(id, text | ''), onEditOff(), onFatal(Error), onLink('lost' | 'ok') }
  constructor(o) {
    this.o = o;
    this.model = MODEL;
    this.keyterms = o.keyterms || [];
    this.edit = o.edit || ''; this.waiting = []; this.misses = 0; // фразы, ждущие перевода: { id, text, timer }
    this.queue = []; this.queued = 0;
    this.partial = ''; this.since = 0;
    this.tries = 0; this.lost = false; this.done = false; this.started = false;
    this.connect();
  }

  push(buf) {
    if (this.done) return;
    if (this.started && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(msg(buf));
      if (this.partial && Date.now() - this.since > LONG_MS) { this.since = Date.now(); this.ws.send(msg(null, true)); }
      return;
    }
    this.queue.push(buf); this.queued += buf.length;
    while (this.queued > QUEUE_MAX) this.queued -= this.queue.shift().length;
  }

  connect() {
    const ws = new WebSocket(buildUrl({ model: this.model, keyterms: this.keyterms, edit: this.edit }), { headers: { 'xi-api-key': this.o.apiKey }, handshakeTimeout: 8000 });
    this.ws = ws; this.started = false;
    const mine = () => this.ws === ws && !this.done;
    ws.on('unexpected-response', (_q, res) => {
      const c = res.statusCode;
      if (mine()) { if (c === 401 || c === 403) this.fatal(ERRORS.auth_error); else this.retry(`HTTP ${c}`); }
      try { ws.terminate(); } catch (_) {}
    });
    ws.on('error', (e) => { if (mine()) this.retry(e.message); });
    ws.on('close', (_c, why) => { if (mine()) this.retry(String(why || '')); else if (this.closed && this.ws === ws) this.closed(); });
    ws.on('message', (raw) => {
      if (this.ws !== ws) return;
      let m; try { m = JSON.parse(raw.toString()); } catch (_) { return; }
      this.onMessage(m);
    });
  }

  onMessage(m) {
    switch (m.message_type) {
      case 'session_started':
        this.started = true; this.tries = 0;
        for (const b of this.queue) this.ws.send(msg(b));
        this.queue = []; this.queued = 0;
        if (this.lost) { this.lost = false; this.o.onLink('ok'); }
        return;
      case 'partial_transcript': {
        const t = (m.text || '').trim();
        if (t && !this.partial) this.since = Date.now();
        this.partial = t;
        if (!this.done) this.o.onPartial(t);
        return;
      }
      case 'committed_transcript':
        this.flush((m.text || '').trim());
        if (this.onCommit) this.onCommit();
        return;
      case 'edited_transcript': {
        const src = (m.text || '').trim(), out = (m.edited_text || '').trim();
        const i = this.waiting.findIndex((w) => w.text === src);
        if (i >= 0) this.edited(this.waiting[i], out);
        return;
      }
      case 'invalid_request':
        if (this.done) return;
        // подсказки или новая модель не подошли — убираем по одному и подключаемся заново, звук ждёт в очереди
        if (this.keyterms.length && /keyterm/i.test(m.error || '')) this.keyterms = [];
        else if (this.edit && /edit/i.test(m.error || '')) { this.edit = ''; this.o.onEditOff(); }
        else if (this.model !== MODEL_OLD && !this.started) this.model = MODEL_OLD;
        else { this.retry(m.error || 'неверный запрос'); return; }
        try { const old = this.ws; this.connect(); old.terminate(); } catch (_) {}
        return;
      default:
        if (!this.done && FATAL.has(m.message_type)) this.fatal(ERRORS[m.message_type]);
        // остальное (перегрузка, лимит длины сессии…) сервер завершает закрытием соединения — тогда подключимся заново
    }
  }

  // Фраза закончена. Незаконченная при обрыве связи тоже не теряется.
  flush(text) {
    this.partial = ''; this.since = 0;
    if (!text) { if (!this.done) this.o.onPartial(''); return; }
    const id = this.o.onFinal(text);
    if (!this.o.edit || !needsTranslation(text)) return;
    if (!this.edit) { this.o.onEdited(id, ''); return; } // ElevenLabs переводить отказался — сразу запасной
    const w = { id, text };
    w.timer = setTimeout(() => this.edited(w, ''), EDIT_WAIT_MS);
    this.waiting.push(w);
  }

  // Пришёл перевод — или его нет: тогда эту фразу переводит запасной способ.
  edited(w, out) {
    const i = this.waiting.indexOf(w);
    if (i < 0) return;
    this.waiting.splice(i, 1); clearTimeout(w.timer);
    const ok = isTranslated(out);
    this.misses = ok ? 0 : this.misses + 1;
    this.o.onEdited(w.id, ok ? out : '');
    if (!this.waiting.length && this.onEditsDone) this.onEditsDone();
    // Три фразы подряд без перевода: дальше за него не платим — подключаемся без инструкции.
    if (this.misses >= 3 && this.edit && !this.done) {
      this.edit = ''; this.o.onEditOff();
      const old = this.ws;
      if (!this.timer) { if (this.partial) this.flush(this.partial); this.connect(); try { old.terminate(); } catch (_) {} }
    }
  }

  retry(why) {
    if (this.done || this.timer) return;
    const dead = this.ws; this.started = false;
    if (this.partial) this.flush(this.partial);
    if (this.tries >= RETRY_MS.length) { this.fatal('Нет связи с ElevenLabs' + (why ? ': ' + why : '') + '.'); return; }
    if (!this.lost) { this.lost = true; this.o.onLink('lost'); }
    this.timer = setTimeout(() => { this.timer = null; if (!this.done) this.connect(); }, RETRY_MS[this.tries++]);
    try { dead.terminate(); } catch (_) {}
  }

  fatal(text) {
    if (this.done) return;
    this.kill();
    this.o.onFatal(new Error(text));
  }

  kill() { this.done = true; for (const w of this.waiting) clearTimeout(w.timer); this.waiting = []; clearTimeout(this.timer); this.timer = null; try { this.ws.terminate(); } catch (_) {} }

  // Дописать последнюю фразу и закрыть.
  async finish(ms = 3000) {
    if (this.done) return;
    this.done = true; clearTimeout(this.timer); this.timer = null;
    if (this.started && this.ws.readyState === WebSocket.OPEN && this.partial) {
      await new Promise((r) => { const t = setTimeout(r, ms); this.onCommit = this.closed = () => { clearTimeout(t); r(); }; this.ws.send(msg(null, true)); });
    }
    if (this.partial) this.flush(this.partial);
    if (this.waiting.length) { // перевод последних фраз
      await new Promise((r) => { const t = setTimeout(r, ms); this.onEditsDone = this.closed = () => { clearTimeout(t); r(); }; });
      for (const w of [...this.waiting]) this.edited(w, '');
    }
    try { this.ws.close(); } catch (_) {}
  }
}

// Весь сеанс: два голоса + события для чата.
class Listener {
  // o: { capture, emit(ev), fallback(text) -> Promise<перевод | ''>, onEditOff(), onStopped() }
  constructor(o) { this.o = o; this.cur = null; this.seq = 0; }
  get active() { return !!this.cur; }
  state() { const c = this.cur; return c ? { active: true, title: c.title, startedAt: c.startedAt } : { active: false }; }

  async start({ title, apiKey, keyterms = [] }) {
    if (this.cur) throw new Error('Прослушивание уже идёт.');
    const c = { title, startedAt: Date.now(), streams: {}, texts: new Map(), chain: Promise.resolve() };
    this.cur = c;
    for (const who of ['them', 'me']) {
      c.streams[who] = new LiveStream({
        apiKey, keyterms, edit: who === 'them' ? INSTRUCTION : '', // переводим только собеседника
        onPartial: (text) => { if (this.cur === c) this.o.emit({ kind: 'partial', who, text }); },
        onFinal: (text) => { const id = ++this.seq; c.texts.set(id, text); this.o.emit({ kind: 'line', id, who, text, at: Date.now(), tr: who === 'them' && needsTranslation(text) }); return id; },
        onEdited: (id, text) => this.translated(c, id, text),
        onEditOff: () => { if (this.o.onEditOff) this.o.onEditOff(); },
        onFatal: (e) => { if (this.cur === c) this.stop(e.message); },
        onLink: (st) => { if (this.cur === c && who === 'them') this.o.emit({ kind: 'note', text: st === 'lost' ? 'Связь с ElevenLabs пропала, подключаюсь заново…' : 'Связь восстановлена.' }); }
      });
    }
    let r;
    try {
      r = await this.o.capture.start({
        onChunk: (who, buf) => { if (this.cur === c) c.streams[who].push(buf); },
        onEnded: (who) => { if (this.cur !== c) return; if (who === 'them') this.stop('Звук компьютера больше не приходит.'); else this.o.emit({ kind: 'note', text: 'Микрофон отключился: дальше слышно только собеседника.' }); }
      });
    } catch (e) {
      if (this.cur === c) this.cur = null;
      for (const s of Object.values(c.streams)) s.kill();
      throw c.reason ? new Error(c.reason) : e; // ключ отклонён, пока открывался звук, — это и есть причина
    }
    if (this.cur !== c) { await this.o.capture.stop(); throw new Error(c.reason || 'Прослушивание остановлено.'); } // остановили или отказал ключ, пока запускалось
    if (r && r.micError) { c.streams.me.kill(); this.o.emit({ kind: 'note', text: 'Ваш голос не записывается: ' + r.micError + '.' }); }
    c.ready = true;
    return this.state();
  }

  translated(c, id, text) {
    const src = c.texts.get(id); c.texts.delete(id);
    if (text) { this.o.emit({ kind: 'tr', id, text, how: 'eleven' }); return; }
    // Запасной переводчик работает по очереди: локальная модель не считает две фразы сразу.
    c.chain = c.chain.then(() => this.o.fallback(src)).then((t) => this.o.emit({ kind: 'tr', id, text: t || '', how: 'local' })).catch(() => this.o.emit({ kind: 'tr', id, text: '', how: 'none' }));
  }

  async stop(reason = '') {
    const c = this.cur;
    if (!c) return false;
    c.reason = reason;
    this.cur = null;
    await this.o.capture.stop().catch(() => {});
    await Promise.all(Object.values(c.streams).map((s) => s.finish()));
    if (!c.ready) return true; // ещё не началось: причину вернёт start()
    this.o.emit({ kind: 'stop', title: c.title, seconds: Math.round((Date.now() - c.startedAt) / 1000), reason });
    if (this.o.onStopped) this.o.onStopped();
    return true;
  }
}

module.exports = { Listener, LiveStream, buildUrl };
