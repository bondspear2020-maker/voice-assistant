// «Прослушивание»: непрерывное распознавание разговора через ElevenLabs Scribe v3 Live (WebSocket).
// Отличие от scribe.js: там одна фраза от нажатия до отпускания, здесь — поток на весь разговор:
// паузы между фразами находит сам сервер (commit_strategy=vad), а при обрыве связи мы подключаемся заново.
// Каждый голос (собеседник / вы) — отдельное соединение, поэтому видно, кто говорит.
const WebSocket = require('ws');
const { ERRORS } = require('./scribe');
const { INSTRUCTION, needsTranslation, isTranslated, tidy } = require('./translate');

const BASE = () => process.env.VA_STT_WS_URL || 'wss://api.elevenlabs.io';
const MODEL = 'scribe_v3_live';
const MODEL_OLD = 'scribe_v2_realtime'; // если v3 для ключа недоступна
const RATE = 16000;
const QUEUE_MAX = RATE * 2 * 30; // без связи храним последние 30 секунд звука
// Перевод должен идти следом за речью: отдаём её кусками примерно по 5 слов, не дожидаясь конца фразы.
const CUT = { sentence: 3, comma: 4, words: 5, hard: 7, gapMs: 900, steadyMs: 250, answerMs: 3000 }; // слов: до конца предложения / до запятой / обычный кусок / в любом случае
// На этих словах кусок не обрываем — ждём ещё одно-два: «I need access to | Zoho» перевести нельзя.
const HANG = new Set("a an the to of in on at for with from by and or but so if that which who i you we he she it they my your our his her their its this these is are was were be been am do does did have has had will would can could should not don't very more i'm it's we're you're they're i'll we'll и в на с к по за из от для не что а но".split(' '));
function shouldCut(text, steadyMs) {
  const w = text.split(/\s+/).filter(Boolean), n = w.length;
  if (n >= CUT.hard) return true;
  if (n >= CUT.words && !HANG.has(w[n - 1].toLowerCase().replace(/’/g, "'"))) return true;
  if (steadyMs < CUT.steadyMs) return false; // знак в конце черновика часто временный — ждём, пока устоится
  return (/[.?!…]["»”']?$/.test(text) && n >= CUT.sentence) || (/[,;:—]$/.test(text) && n >= CUT.comma);
}

// Распознавание иногда ставит китайские знаки препинания, а оборванную фразу кончает дефисом.
const MARKS = { '。': '.', '，': ',', '？': '?', '！': '!', '：': ':', '；': ';', '、': ',' };
const cleanText = (t) => String(t || '').replace(/\s*([。，？！：；、])\s*/g, (_, m) => MARKS[m] + ' ').replace(/\s+/g, ' ').replace(/\s*[-–—]+\s*$/, '').trim();
// Продолжение той же фразы начинается с маленькой буквы. Только служебные слова: имена и названия не трогаем.
const SMALL = new Set('a an the and but or so on in at to of for with from by as if when how what that this it is are was you we he she they my your not because which who и а но или на в во с со к по за из от для как что это то так когда если потому который мы вы он она они не'.split(' '));
const continued = (t) => t.replace(/^\p{Lu}[\p{L}’']*/u, (w) => (SMALL.has(w.toLowerCase()) ? w.toLowerCase() : w));

// Эхо: без наушников микрофон слышит собеседника из колонок. Сравниваем пары соседних слов.
// Перевод куска — часть общей фразы: без своей большой буквы в начале и без лишней точки в конце. Имена (есть в оригинале с большой буквы) не трогаем.
function joinTr(t, src, cont) {
  let [main, ...notes] = t.split('💬').map((x) => x.trim());
  if (!/[.?!…]["»”']?$/.test(src)) main = main.replace(/([^.])\.$/, '$1');
  const names = String(src).split(/\s+/).slice(1).some((w) => /^\p{Lu}/u.test(w) && !/^I\b/.test(w)) || /^(?!I\b)\p{Lu}[^\s]*\s*$/u.test(src);
  if (cont) main = names ? continued(main) : main.replace(/^[А-ЯЁ](?=[а-яё\s])/, (x) => x.toLowerCase());
  return [main, ...notes.map((n) => '💬 ' + n)].join(' ').trim();
}
const wordsOf = (t) => String(t).toLowerCase().replace(/[’']/g, '').match(/[\p{L}\p{N}]+/gu) || [];
function isEcho(mine, heard) {
  const a = wordsOf(mine), b = wordsOf(heard);
  if (!a.length || !b.length) return false;
  if (a.length < 3) return ` ${b.slice(-25).join(' ')} `.includes(` ${a.join(' ')} `);
  const pairs = new Set(b.slice(1).map((w, i) => b[i] + ' ' + w));
  let hit = 0; for (let i = 1; i < a.length; i++) if (pairs.has(a[i - 1] + ' ' + a[i])) hit++;
  return hit / (a.length - 1) >= 0.5;
}
const RETRY_MS = [500, 1000, 2000, 4000, 8000];
// Повторять бесполезно: нужно действие человека.
// Оборвали речь на полуслове мысли, а распознавание поставило точку само — убираем её: дальше идёт продолжение.
const bare = (t) => wordsOf(t).join(' ');
const unDot = (text, draft) => (draft && !/[.?!…]$/.test(draft) && /[^.]\.$/.test(text) && bare(text) === bare(draft) ? text.slice(0, -1) : text);
const EDIT_WAIT_MS = 7000; // столько ждём перевод от ElevenLabs, потом — запасной
const FATAL = new Set(['auth_error', 'quota_exceeded', 'unaccepted_terms']);

function buildUrl({ model = MODEL, keyterms = [], edit = '', pause = 0.8 } = {}) {
  const p = new URLSearchParams({ model_id: model, audio_format: 'pcm_16000', commit_strategy: 'vad', vad_silence_threshold_secs: String(pause) });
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
    this.partial = ''; this.changedAt = 0; this.cutAt = 0; this.cutting = false; this.cutFails = 0;
    this.tries = 0; this.lost = false; this.done = false; this.started = false;
    this.connect();
  }

  push(buf) {
    if (this.done) return;
    if (this.started && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(msg(buf));
      this.maybeCut();
      return;
    }
    this.queue.push(buf); this.queued += buf.length;
    while (this.queued > QUEUE_MAX) this.queued -= this.queue.shift().length;
  }

  // Сервер просьбу закончить фразу может не принять: дважды не ответил — больше не режем, остаются паузы.
  maybeCut(now = Date.now()) {
    if (this.cutting) { if (now - this.cutAt > CUT.answerMs) { this.cutting = false; this.cutFails++; } return; }
    if (this.o.cut === false || this.cutFails >= 2 || !this.partial || now - this.cutAt < CUT.gapMs || !shouldCut(this.partial, now - this.changedAt)) return;
    this.cutting = true; this.cutAt = now; this.cutText = this.partial;
    this.ws.send(msg(null, true));
  }

  connect() {
    const ws = new WebSocket(buildUrl({ model: this.model, keyterms: this.keyterms, edit: this.edit, pause: this.o.pause }), { headers: { 'xi-api-key': this.o.apiKey }, handshakeTimeout: 8000 });
    this.ws = ws; this.started = false; this.cutting = false;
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
        if (t !== this.partial) this.changedAt = Date.now();
        this.partial = t;
        if (!this.done) this.o.onPartial(t);
        return;
      }
      case 'committed_transcript':
        { const text = (m.text || '').trim(), draft = this.cutting ? this.cutText : '';
          if (this.cutting) { this.cutting = false; this.cutFails = 0; }
          this.cutAt = Date.now();
          this.flush(text, unDot(text, draft)); }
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
  flush(text, shown = text) {
    this.partial = '';
    if (!text) { if (!this.done) this.o.onPartial(''); return; }
    const id = this.o.onFinal(shown);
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
    if (ok) this.misses = 0; else if (wordsOf(w.text).length >= 3) this.misses++; // «Zoho CRM» без перевода — не отказ
    this.o.onEdited(w.id, ok ? out : '');
    if (!this.waiting.length && this.onEditsDone) this.onEditsDone();
    // Пять кусков подряд без перевода: дальше за него не платим — подключаемся без инструкции.
    if (this.misses >= 5 && this.edit && !this.done) {
      this.edit = ''; this.o.onEditOff();
      const old = this.ws;
      if (!this.timer) { if (this.partial) this.flush(this.partial); this.connect(); try { old.terminate(); } catch (_) {} }
    }
  }

  retry(why) {
    if (this.done || this.timer) return;
    if (this.cutting) { this.cutting = false; this.cutFails++; } // связь закрыли в ответ на нашу просьбу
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
  // o: { capture, emit(ev), record({ title }) -> Session истории | null, fallback(text) -> Promise<перевод | ''>, onEditOff(), onStopped() }
  constructor(o) { this.o = o; this.cur = null; this.seq = 0; }
  get active() { return !!this.cur; }
  state() { const c = this.cur; return c ? { active: true, title: c.title, startedAt: c.startedAt } : { active: false }; }

  async start({ title, apiKey, keyterms = [] }) {
    if (this.cur) throw new Error('Прослушивание уже идёт.');
    const c = { title, startedAt: Date.now(), streams: {}, texts: new Map(), chain: Promise.resolve(), heard: [], now: '', themAt: 0, open: {}, cont: new Set() };
    this.cur = c;
    for (const who of ['them', 'me']) {
      c.streams[who] = new LiveStream({
        apiKey, keyterms, edit: who === 'them' ? INSTRUCTION : '', // переводим только собеседника
        cut: who === 'them', pause: who === 'them' ? 0.5 : 1.2, // ваши слова не переводятся — и резать их незачем
        onPartial: (text) => { if (this.cur === c) this.partial(c, who, text); },
        onFinal: (text) => this.final(c, who, text),
        onEdited: (id, text) => this.translated(c, id, text),
        onEditOff: () => { if (this.o.onEditOff) this.o.onEditOff(); },
        onFatal: (e) => { if (this.cur === c) this.stop(e.message); },
        onLink: (st) => { if (this.cur === c && who === 'them') this.o.emit({ kind: 'note', text: st === 'lost' ? 'Связь с ElevenLabs пропала, подключаюсь заново…' : 'Связь восстановлена.' }); }
      });
    }
    let r;
    try {
      c.rec = this.o.record ? this.o.record({ title }) : null;
      if (c.rec) c.id = c.rec.id;
      r = await this.o.capture.start({
        onChunk: (who, buf) => { if (this.cur === c) c.streams[who].push(buf); },
        onEnded: (who) => { if (this.cur !== c) return; if (who === 'them') this.stop('Звук компьютера больше не приходит.'); else this.o.emit({ kind: 'note', text: 'Микрофон отключился: дальше слышно только собеседника.' }); }
      });
    } catch (e) {
      if (this.cur === c) this.cur = null;
      for (const s of Object.values(c.streams)) s.kill();
      if (c.rec) c.rec.discard();
      throw c.reason ? new Error(c.reason) : e; // ключ отклонён, пока открывался звук, — это и есть причина
    }
    if (this.cur !== c) { await this.o.capture.stop(); if (c.rec) c.rec.discard(); throw new Error(c.reason || 'Прослушивание остановлено.'); } // остановили или отказал ключ, пока запускалось
    if (r && r.micError) { c.streams.me.kill(); this.o.emit({ kind: 'note', text: 'Ваш голос не записывается: ' + r.micError + '.' }); }
    c.ready = true;
    return this.state();
  }

  // Что собеседник говорил за последние секунды — с этим сравниваем микрофон.
  recent(c) { const from = Date.now() - 20000; c.heard = c.heard.filter((h) => h.at > from); return c.heard.map((h) => h.text).join(' ') + ' ' + c.now; }

  partial(c, who, text) {
    text = cleanText(text);
    if (who === 'them') { c.now = text; if (text) c.themAt = Date.now(); } else if (text && (wordsOf(text).length < 3 || isEcho(text, this.recent(c)))) return; // похоже на эхо или рано судить
    this.o.emit({ kind: 'partial', who, text });
  }

  final(c, who, text) {
    const id = ++this.seq, raw = text;
    text = cleanText(text);
    if (!text) return id;
    // прошлый кусок оборвался без точки — этот его продолжает
    if (c.open[who]) { text = continued(text); c.cont.add(id); }
    const line = () => { if (who === 'me') c.open.me = !/[.?!…]["»”']?$/.test(text); const l = { id, who, text, at: Date.now(), tr: who === 'them' && needsTranslation(text) }; if (c.rec) c.rec.line(l); this.o.emit({ kind: 'line', ...l }); };
    if (who === 'them') { c.now = ''; c.themAt = Date.now(); c.heard.push({ text, at: Date.now() }); c.texts.set(id, raw); c.open.them = !/[.?!…]["»”']?$/.test(text); line(); return id; }
    const drop = () => { if (!isEcho(text, this.recent(c))) return false; this.o.emit({ kind: 'partial', who, text: '' }); if (!c.echo) { c.echo = true; this.o.emit({ kind: 'note', text: 'Микрофон слышит собеседника из колонок: эти повторы убираю. В наушниках будет точнее.' }); } return true; };
    if (drop()) return id;
    // Собеседник только что говорил, а его текст мог ещё не дойти: проверяем ещё раз чуть позже.
    if (Date.now() - c.themAt < 3000 || !c.heard.length) { const p = new Promise((r) => setTimeout(() => { if (!drop()) line(); r(); }, 1200)); (c.holds = c.holds || []).push(p); } else line();
    return id;
  }

  translated(c, id, text) {
    const src = c.texts.get(id); c.texts.delete(id);
    const nice = (t) => joinTr(tidy(cleanText(t)), src, c.cont.has(id));
    const put = (x, how) => { if (c.rec && x) c.rec.translate(id, x); this.o.emit({ kind: 'tr', id, text: x, how }); };
    if (text) { put(nice(text), 'eleven'); return; }
    // Запасной переводчик работает по очереди: локальная модель не считает две фразы сразу.
    c.chain = c.chain.then(() => this.o.fallback(src)).then((t) => put(t ? nice(t) : '', 'local')).catch(() => put('', 'none'));
  }

  async stop(reason = '') {
    const c = this.cur;
    if (!c) return false;
    c.reason = reason;
    this.cur = null;
    await this.o.capture.stop().catch(() => {});
    await Promise.all(Object.values(c.streams).map((s) => s.finish()));
    await Promise.all(c.holds || []);
    if (!c.ready) return true; // ещё не началось: причину вернёт start()
    const saved = c.rec ? c.rec.finish() : false;
    this.o.emit({ kind: 'stop', title: c.title, seconds: Math.round((Date.now() - c.startedAt) / 1000), reason, saved: saved ? c.rec.id : '' });
    if (this.o.onStopped) this.o.onStopped();
    return true;
  }
}

module.exports = { joinTr, unDot, Listener, LiveStream, buildUrl, shouldCut, isEcho, cleanText, continued };
