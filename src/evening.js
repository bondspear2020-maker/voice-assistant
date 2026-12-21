'use strict';
// «Видео на вечер» (модуль YouTube): днём сохраняете ссылку, вечером — одной кнопкой или голосом подборка в чате.
// Название, канал и превью — из открытого oEmbed YouTube (без ключа); длительность — со страницы видео, если получится.
const fs = require('fs');
const path = require('path');

const MAX = 100;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

// Ссылка на видео YouTube → { id, url }. Понимает watch?v=, youtu.be, shorts, live, embed, m. и music.
function parseVideoUrl(text) {
  const s = String(text || '');
  const m = s.match(/https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^\s#]*&)?v=|shorts\/|live\/|embed\/|v\/)|youtu\.be\/)([\w-]{11})(?![\w-])[^\s]*/i);
  if (!m) return null;
  let t = 0;
  const tm = m[0].match(/[?&#]t=(\d+)s?(?![\w])/) || m[0].match(/[?&#]start=(\d+)/);
  if (tm) t = Number(tm[1]) || 0;
  return { id: m[1], url: `https://www.youtube.com/watch?v=${m[1]}${t ? `&t=${t}s` : ''}`, t };
}

// Голосовые команды. 'add' — сохранить (ссылка из фразы или из буфера обмена), 'show' — показать подборку, 'clear' — очистить.
// «Что глянуть вечером» без слова «видео» — это кино (модуль IMDb), сюда не попадает.
function parseEvening(text) {
  const t = String(text || '').toLowerCase().replace(/ё/g, 'е').replace(/[.,!?…]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 300) return null;
  const url = parseVideoUrl(text);
  const evening = /на вечер|вечерн/.test(t);
  const verb = /(^|\s)(отложи|отложить|сохрани|сохранить|добавь|добавить|запомни|закинь)(\s|$)/.test(t);
  // «отложи на вечер», «отложи это/видео/ссылку на вечер» — но не «отложи встречу на вечер»
  const bare = /^(пожалуйста )?(отложи|сохрани|добавь|запомни|закинь)( (это|его|ее|видео|ролик|ссылку))* на вечер( пожалуйста)?$/.test(t);
  if (verb && (url ? evening || /отлож/.test(t) : bare || (evening && /видео|ролик|ссылк/.test(t)))) {
    return { action: 'add', url: url ? url.url : null };
  }
  if (/(очисти|очистить|удали все|удалить все)/.test(t) && (evening || /отложенн/.test(t))) return { action: 'clear' };
  if ((evening && /видео|ролик|ютуб|youtube/.test(t)) || /отложенн\S* (видео|ролик)/.test(t) || /что я отложил/.test(t)) return { action: 'show' };
  return null;
}

const fmtLen = (s) => {
  s = Math.round(Number(s) || 0);
  if (!s) return '';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
};
// «1 час 40 минут» — для голоса
function sayDuration(sec) {
  const min = Math.round((Number(sec) || 0) / 60);
  if (!min) return '';
  const h = Math.floor(min / 60), m = min % 60;
  const w = (n, a, b, c) => { const d = n % 10, dd = n % 100; return d === 1 && dd !== 11 ? a : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? b : c; };
  return [h ? `${h} ${w(h, 'час', 'часа', 'часов')}` : '', m ? `${m} ${w(m, 'минута', 'минуты', 'минут')}` : ''].filter(Boolean).join(' ');
}

class EveningList {
  constructor(file, { fetchImpl, now = () => Date.now() } = {}) {
    this.file = file;
    this.fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    this.now = now;
    this.data = { items: [], remind: false, remindAt: '20:00', lastRemind: '' };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (_) {}
    if (!Array.isArray(this.data.items)) this.data.items = [];
  }
  save() {
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); } catch (_) {}
  }
  list() { return this.data.items.slice(); }
  config() { return { remind: !!this.data.remind, remindAt: this.data.remindAt || '20:00' }; }
  setConfig({ remind, remindAt } = {}) {
    if (remind !== undefined) this.data.remind = !!remind;
    if (remindAt !== undefined && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(remindAt))) this.data.remindAt = String(remindAt);
    this.save();
    return this.config();
  }

  async _meta(v) {
    const meta = { title: '', channel: '', thumb: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`, length: 0 };
    try {
      const r = await this.fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + v.id)}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(12000) });
      if (r.status === 401 || r.status === 403 || r.status === 404) meta.missing = r.status === 404;
      if (r.ok) { const j = await r.json(); meta.title = String(j.title || ''); meta.channel = String(j.author_name || ''); }
    } catch (_) {}
    try {
      const r = await this.fetch(`https://www.youtube.com/watch?v=${v.id}`, { headers: { 'user-agent': UA, 'accept-language': 'ru,en;q=0.6', cookie: 'SOCS=CAI; CONSENT=YES+1' }, signal: AbortSignal.timeout(15000) });
      if (r.ok) {
        const html = await r.text();
        const len = html.match(/"lengthSeconds":"(\d+)"/);
        if (len) meta.length = Number(len[1]);
        if (!meta.title) { const t = html.match(/<meta name="title" content="([^"]+)"/) || html.match(/<title>([^<]+?)(?: - YouTube)?<\/title>/); if (t) meta.title = t[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'"); }
        if (!meta.channel) { const c = html.match(/"ownerChannelName":"((?:[^"\\]|\\.)*)"/); if (c) meta.channel = JSON.parse(`"${c[1]}"`); }
      }
    } catch (_) {}
    return meta;
  }

  // Добавить по ссылке. Возвращает { ok, item, text, dup }
  async add(url) {
    const v = parseVideoUrl(url);
    if (!v) return { ok: false, text: 'Это не ссылка на видео YouTube. Нужна ссылка вида youtube.com/watch?v=… или youtu.be/….' };
    const old = this.data.items.find((x) => x.id === v.id);
    if (old) return { ok: true, dup: true, item: old, text: `Это видео уже отложено на вечер: «${old.title || old.url}».` };
    const meta = await this._meta(v);
    if (meta.missing && !meta.title) return { ok: false, text: 'YouTube не нашёл такое видео — возможно, оно удалено или скрыто.' };
    const item = { id: v.id, url: v.url, title: meta.title || 'Видео YouTube', channel: meta.channel, thumb: meta.thumb, length: meta.length, added: new Date(this.now()).toISOString() };
    this.data.items.unshift(item);
    this.data.items = this.data.items.slice(0, MAX);
    this.save();
    return { ok: true, item, text: `Отложил на вечер: «${item.title}»${item.channel ? ` — ${item.channel}` : ''}.` };
  }
  remove(id) {
    const n = this.data.items.length;
    this.data.items = this.data.items.filter((x) => x.id !== id);
    this.save();
    return this.data.items.length < n;
  }
  clear() { const n = this.data.items.length; this.data.items = []; this.save(); return n; }
  // Сводка: количество и общая длительность
  summary() {
    const items = this.list();
    const total = items.reduce((a, x) => a + (Number(x.length) || 0), 0);
    const known = items.every((x) => x.length);
    if (!items.length) return { items, total, text: 'На вечер ничего не отложено. Добавьте ссылку в настройках YouTube или скопируйте ссылку на видео и скажите: «отложи на вечер».' };
    const dur = sayDuration(total);
    const text = items.length === 1
      ? `На вечер одно видео: «${items[0].title}»${dur ? `, ${dur}` : ''}.`
      : `На вечер ${items.length} видео${dur ? `, всего ${known ? '' : 'примерно '}${dur}` : ''}.`;
    return { items, total, text };
  }
  // Пора ли напомнить вечером (раз в день, в заданное время, если список не пуст)
  dueReminder(date = new Date(this.now())) {
    if (!this.data.remind || !this.data.items.length) return false;
    const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    if (this.data.lastRemind === day) return false;
    const [h, m] = String(this.data.remindAt || '20:00').split(':').map(Number);
    if (date.getHours() * 60 + date.getMinutes() < h * 60 + m) return false;
    this.data.lastRemind = day;
    this.save();
    return true;
  }
}

module.exports = { parseVideoUrl, parseEvening, EveningList, fmtLen, sayDuration };
