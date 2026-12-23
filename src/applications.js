'use strict';
// «Отклики» (модуль «Карьера»): вакансии, на которые вы откликнулись, и их статусы — Ожидание, Рассмотрение, Отказ.
// Ответы компаний помощник узнаёт в новых письмах Gmail и меняет статус сам. Список можно передать из чата с Claude
// письмом самому себе с темой «[VoiceAssistant] Отклики» и JSON внутри (мост), а выгрузить — в JSON-файл.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STATUSES = { wait: 'Ожидание', review: 'Рассмотрение', reject: 'Отказ' };
const BRIDGE_SUBJECT = '[VoiceAssistant] Отклики';
const MAX = 300;
const uid = () => crypto.randomBytes(5).toString('hex');
const pad = (n) => String(n).padStart(2, '0');
const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const clean = (v, n = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const low = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');

// «Ожидание», «рассмотрение», «отказ», «wait», «interview» → wait | review | reject
function normStatus(v) {
  const s = low(v).trim();
  if (!s) return 'wait';
  if (/^(reject|отказ|відмов|declin|closed)/.test(s)) return 'reject';
  if (/^(review|рассмотр|розгляд|interview|собесед|співбесід|приглаш|offer|оффер)/.test(s)) return 'review';
  return 'wait';
}
function normDate(v) {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/) || String(v || '').match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!m) return '';
  return m[1].length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[3]}-${m[2]}-${m[1]}`;
}
function siteOf(url) {
  const h = (String(url || '').match(/^https?:\/\/(?:www\.)?([^/]+)/i) || [])[1] || '';
  return { 'work.ua': 'Work.ua', 'jobs.dou.ua': 'DOU', 'dou.ua': 'DOU', 'djinni.co': 'Djinni', 'robota.ua': 'robota.ua', 'linkedin.com': 'LinkedIn', 'upwork.com': 'Upwork' }[h.toLowerCase()] || h;
}
const cleanUrl = (u) => { const s = clean(u, 500); return /^https?:\/\//i.test(s) ? s.replace(/[?#].*$/, (q) => (/utm_|from=|#apply/.test(q) ? '' : q)) : ''; };
function normApp(a, now) {
  if (!(now instanceof Date)) now = new Date();
  if (!a || typeof a !== 'object') return null;
  const company = clean(a.company ?? a['компания'], 80);
  const title = clean(a.title ?? a.vacancy ?? a.position ?? a['вакансия'], 120);
  if (!company && !title) return null;
  const url = cleanUrl(a.url ?? a.link ?? a['ссылка']);
  return {
    id: clean(a.id, 20) || uid(),
    company, title,
    site: clean(a.site ?? a['сайт'], 40) || siteOf(url),
    url,
    applied: normDate(a.applied ?? a.date ?? a['дата']) || today(now),
    status: normStatus(a.status ?? a['статус']),
    requirements: clean(a.requirements ?? a['требования'], 600),
    improve: clean(a.improve ?? a['подтянуть'], 300),
    notes: clean(a.notes ?? a['заметки'], 600),
    lastReply: normDate(a.lastReply) || '',
    emails: (Array.isArray(a.emails) ? a.emails : []).map((e) => low(e).trim()).filter((e) => /^[^@\s]+@[^@\s]+$/.test(e) || /^@[a-z0-9.-]+$/.test(e)).filter((e) => !JOB_SITES.test(e)).slice(0, 10), // адреса и домены компании
    history: Array.isArray(a.history) ? a.history.slice(-20) : [],
  };
}

// --- ответы компаний в письмах ---
const REJECT = [/к сожалению/, /на жаль/, /unfortunately/, /not (be )?moving forward/, /move forward with other/, /other candidates?/, /інш(ого|их) кандидат/, /другого кандидата/, /другие кандидат/, /we regret/, /regret to inform/, /position has been filled/, /вакансі[яю] (вже )?закрит/, /вакансия (уже )?закрыт/, /не (можемо|можем) (вам )?(запропонувати|предложить)/, /не готов[иы] (вам )?(запропонувати|предложить|продолжить)/, /вирішили (не продовжувати|продовжити з іншим)/, /решили (не продолжать|продолжить с другим)/, /not a (good )?fit/, /відмов/, /отказ/];
const REVIEW = [/запрошу(ємо|ю)/, /приглаша(ем|ю)/, /співбесід/, /собеседован/, /\binterview\b/, /познайом/, /познаком/, /созвон/, /зідзвон/, /дзвін(ок|ка)/, /звон(ок|ка)/, /\bcall\b/, /тестов(е|ое) (завдання|задание)/, /test (task|assignment)/, /розгляд/, /рассмотр/, /next (step|stage)/, /наступн(ий|ого) (етап|крок)/, /следующ(ий|его) (этап|шаг)/, /interested in your/, /зацікав/, /заинтересова/, /хотіли б (поспілкуватися|обговорити)/, /хотели бы (пообщаться|обсудить)/, /calendly\.com/, /schedule a (time|call|meeting)/];
// Как называется компания в письме: «Bes» — и «BES», «b-eng-s», и домен из ссылки на сайт компании
const keyOf = (s) => low(s).replace(/\b(tech|inc|llc|ltd|group|company|ukraine|ua|тов|ооо)\b/g, '').replace(/[^a-zа-яіїєґ0-9]+/g, '');
function verdictOf(text) {
  const t = dropUnsub(low(text));
  if (REJECT.some((r) => r.test(t))) return 'reject';
  if (REVIEW.some((r) => r.test(t))) return 'review';
  return null;
}
// robota.ua шлёт письма со старого домена: noreply@mailing.rabota.ua
const JOB_SITES = /[@.](work\.ua|dou\.ua|djinni\.co|r[oa]bota\.ua|linkedin\.com|jooble\.(org|com)|upwork\.com)/i;
// Подвал письма: «відмовитися від розсилки», «отказаться от рассылки» — это не отказ компании
const dropUnsub = (t) => t.replace(/(відмов|отказ)[а-яіїєґ]*\s+(від|от)\s+([а-яіїєґ]+\s+){0,3}(розсил|рассыл|підпис|подпис|лист|пис[еь]м|сповіщ|повідомл|уведомл)[а-яіїєґ]*/g, ' ');
// Сайт подтверждает, что ваш отклик отправлен, — компания ещё ничего не ответила
const SENT = [/резюме\s+(було |было )?(успішно |успешно )?(доставлен|надіслан|відправлен|отправлен)/, /звіт про відгук/, /отч[её]т об? отклике/, /ви успішно відгукнулися/, /вы успешно откликнулись/, /(відгук|отклик)\s(?:(?!\n\n)[\s\S]){0,250}?(доставлен|надіслан|відправлен|отправлен)/, /(отримали|получили) ваш[еу]? (відгук|отклик|резюме)/, /your application (was|has been) (successfully )?(sent|submitted|received|delivered)/, /(we )?(have )?received your (application|cv|resume)/];
// Компания только открыла отклик — это ещё не приглашение и не ответ
const VIEWED = [/переглянул[аио] ваш/, /переглянув ваш/, /просмотрел[аи]? ваш/, /(viewed your|your application was viewed)/];
const has = (list, t) => list.some((r) => r.test(t));
// На сайтах вакансий ниже самого уведомления — подборка похожих вакансий и реклама: их не читаем
const siteCore = (t) => t.split(/(?:відгукуйтесь|откликайтесь) на (?:схожі|похожие)|вакансії, які можуть вам підійти|вакансии, которые могут вам подойти|(?:схожі|похожие) вакансі?и?ї?/)[0];
// Рассылки сайтов: подборки вакансий, «вакансии для вас», уведомления — это не ответ компании
const DIGEST = [/добірк/, /підбірк/, /подборк/, /нов(і|ые|ых|их) вакансі/, /новые вакансии/, /вакансі[їй] (для вас|за \d)/, /вакансии (для вас|за \d)/, /рекомендован/, /new jobs?\b/, /jobs? (alert|for you|matching)/, /recommended jobs?/, /\bdigest\b/, /розсилк/, /рассылк/, /weekly|щотижнев|еженедел/, /схож(і|ие) вакансі/, /похож(ие|их) ваканси/];
function isDigest(subject, text) {
  const s = String(subject || '').toLowerCase();
  if (DIGEST.some((r) => r.test(s))) return true;
  // в теле — много разных вакансий подряд (список ссылок на вакансии)
  const links = String(text || '').match(/(\/vacancies\/\d+|\/jobs\/\d+|vacancy\d+|djinni\.co\/jobs\/)/gi) || [];
  return new Set(links.map((x) => x.toLowerCase())).size >= 4;
}

class Applications {
  constructor(file, { now = () => new Date() } = {}) {
    this.file = file;
    this.now = now;
    this.data = { items: [], bridgeSeen: [] };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (_) {}
    this.data.items = (Array.isArray(this.data.items) ? this.data.items : []).map((x) => normApp(x)).filter(Boolean);
    if (!Array.isArray(this.data.bridgeSeen)) this.data.bridgeSeen = [];
    if (this.data.items.filter((it) => this._undoFalseReplies(it)).length) this.save();
  }
  // Прошлые версии принимали уведомления сайтов («резюме доставлено», «отклик просмотрен») за ответ компании — вернуть прежний статус
  _undoFalseReplies(it) {
    const isFalse = (h) => h && h.from && JOB_SITES.test(h.from) && (has(SENT, low(h.subject)) || has(VIEWED, low(h.subject)));
    const good = it.history.filter((h) => !isFalse(h));
    if (good.length === it.history.length) return false;
    const last = it.history[it.history.length - 1];
    if (isFalse(last)) it.status = good.length ? normStatus(good[good.length - 1].status) : 'wait';
    const reply = good.filter((h) => h.from).pop();
    it.lastReply = reply ? today(new Date(reply.at)) : '';
    it.history = good;
    return true;
  }
  save() { try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.data, null, 1)); } catch (_) {} }
  list() { return this.data.items.slice(); }
  get(id) { return this.data.items.find((x) => x.id === id) || null; }
  _same(a) {
    return this.data.items.find((x) => x.id === a.id)
      || (a.url && this.data.items.find((x) => x.url && x.url === a.url))
      || this.data.items.find((x) => keyOf(x.company) === keyOf(a.company) && low(x.title) === low(a.title));
  }
  // Добавить или обновить. Возвращает { item, added, changed: [поля], statusChanged }
  upsert(raw, { source = 'app' } = {}) {
    const ex = raw && raw.id ? this.get(String(raw.id)) : null;
    const a = normApp(ex ? { ...ex, history: [], ...Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined)) } : raw, this.now()); // правка по id — можно прислать только изменённые поля
    if (!a) throw new Error('Нужны хотя бы компания или вакансия.');
    const old = this._same(a);
    if (!old) {
      if (this.data.items.length >= MAX) throw new Error(`Не больше ${MAX} откликов.`);
      a.history.push({ at: this.now().toISOString(), status: a.status, note: source === 'mail' ? 'добавлено письмом' : 'добавлено' });
      this.data.items.unshift(a);
      this.save();
      return { item: a, added: true, changed: [], statusChanged: false };
    }
    const changed = [];
    if (a.emails.length) { const e = [...new Set([...old.emails, ...a.emails])].slice(0, 10); if (e.length !== old.emails.length) { old.emails = e; changed.push('emails'); } }
    for (const k of ['company', 'title', 'site', 'url', 'applied', 'requirements', 'improve', 'notes', 'lastReply']) {
      if (k in raw && raw[k] !== undefined && a[k] && low(a[k]) !== low(old[k])) { old[k] = a[k]; changed.push(k); }
    }
    let statusChanged = false;
    const st = raw.status ?? raw['статус'];
    if (st !== undefined && st !== null && st !== '' && a.status !== old.status) {
      old.status = a.status; statusChanged = true; changed.push('status');
      old.history.push({ at: this.now().toISOString(), status: a.status, note: 'изменено' });
    }
    if (changed.length) this.save();
    return { item: old, added: false, changed, statusChanged };
  }
  setStatus(id, status, { note = '', from = '', subject = '' } = {}) {
    const it = this.get(id);
    if (!it) throw new Error('Отклик не найден.');
    const fa = (low(from).match(/[^<\s]+@[a-z0-9.-]+/) || [])[0];
    if (fa && !JOB_SITES.test(fa) && !/(gmail|ukr\.net|i\.ua|outlook|hotmail|yahoo|icloud|proton)/.test(fa) && !it.emails.includes('@' + fa.split('@')[1])) it.emails.push('@' + fa.split('@')[1]); // запомнить домен компании
    const s = normStatus(status);
    const changed = s !== it.status;
    it.status = s;
    it.lastReply = today(this.now());
    it.history.push({ at: this.now().toISOString(), status: s, note: clean(note, 200), from: clean(from, 120), subject: clean(subject, 160) });
    it.history = it.history.slice(-20);
    this.save();
    return { item: it, changed };
  }
  remove(id) { const n = this.data.items.length; this.data.items = this.data.items.filter((x) => x.id !== id); this.save(); return this.data.items.length < n; }
  find(q) {
    const k = keyOf(q), l = low(q).trim();
    if (!l) return [];
    return this.data.items.filter((x) => x.id === q || (k.length >= 2 && keyOf(x.company) === k) || low(x.title) === l || (l.length >= 3 && (low(x.company).includes(l) || low(x.title).includes(l))));
  }
  // Письмо — ответ по одному из откликов? → { item, verdict: 'review'|'reject'|'viewed'|null }
  matchMail({ from = '', subject = '', text = '' } = {}) {
    if (!this.data.items.length) return null;
    const jobSite = JOB_SITES.test((low(from).match(/[^<\s]+@[a-z0-9.-]+/) || [])[0] || '');
    const subj = low(subject);
    if (jobSite) {
      text = siteCore(low(text));
      if (has(SENT, subj) || (!has(VIEWED, subj) && has(SENT, text))) return null; // «ваш отклик доставлен»
    }
    if (isDigest(subject, text)) return null;
    const hay = low(`${from}\n${subject}\n${String(text).slice(0, 6000)}`);
    const hayKey = hay.replace(/[^a-zа-яіїєґ0-9]+/g, '');
    const fromAddr = (low(from).match(/[^<\s]+@[a-z0-9.-]+/) || [])[0] || '';
    const fromDomain = (fromAddr.match(/@([a-z0-9.-]+)/) || [])[1] || '';
    const aboutJob = /(відгук|отклик|резюме|\bcv\b|application|applied|вакансі|вакансия|vacancy|position|кандидат|candidate|співбесід|собеседован|interview)/.test(hay);
    let best = null, bestScore = 0;
    for (const it of this.data.items) {
      const ck = keyOf(it.company);
      // «сильные» признаки: компания названа, письмо с её домена или адреса, ссылка на вакансию
      const strong = (ck.length >= 3 && hayKey.includes(ck)) || (ck.length >= 3 && fromDomain.replace(/[^a-z0-9]/g, '').includes(ck))
        || (it.url && hay.includes(low(it.url))) || (fromAddr && it.emails.some((e) => e === fromAddr || (e.startsWith('@') && fromAddr.endsWith(e))));
      const tk = low(it.title).replace(/\(.*?\)/g, '').trim();
      const titleHit = tk.length >= 6 && hay.includes(tk);
      // письмо с сайта вакансий (рассылки похожих вакансий) — только если названа компания;
      // иначе — компания, или название вакансии в письме об отклике
      const ok = strong || (!jobSite && titleHit && aboutJob);
      if (!ok) continue;
      const score = (strong ? 4 : 0) + (titleHit ? 2 : 0) + (aboutJob ? 1 : 0);
      if (score > bestScore) { best = it; bestScore = score; }
    }
    if (!best) return null;
    let verdict = verdictOf(`${subject}\n${text}`);
    if (!verdict && has(VIEWED, `${subj}\n${low(text)}`)) verdict = 'viewed';
    if (!verdict && has(SENT, `${subj}\n${low(text)}`)) return null; // автоответ «мы получили ваш отклик»
    // с сайта вакансий засчитываем только явный ответ (отказ или приглашение), иначе это уведомление сайта
    if (jobSite && !verdict) return null;
    return { item: best, verdict };
  }
  // Мост из чата с Claude: тело письма с JSON { applications: [...] }
  parseBridge(text) {
    const s = String(text || '');
    const m = s.match(/```(?:json)?\s*([\s\S]*?)```/) || s.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
    if (!m) throw new Error('В письме нет JSON со списком откликов.');
    let data;
    try { data = JSON.parse(m[1]); } catch (e) { throw new Error('JSON в письме не читается: ' + e.message); }
    if (data && !Array.isArray(data) && Array.isArray(data.remove) && !data.applications && !data.company && !data.title) return [];
    const list = Array.isArray(data) ? data : Array.isArray(data.applications) ? data.applications : [data];
    return list.map((x) => normApp(x)).filter(Boolean);
  }
  // Удаление через мост: { "remove": ["Bes", { "company": "Bes", "title": "AI Engineer" }, { "url": "…" }] }
  bridgeRemovals(text) {
    const s = String(text || '');
    const m = s.match(/```(?:json)?\s*([\s\S]*?)```/) || s.match(/(\{[\s\S]*\})/);
    if (!m) return [];
    let data; try { data = JSON.parse(m[1]); } catch { return []; }
    const r = data && !Array.isArray(data) && Array.isArray(data.remove) ? data.remove : [];
    return r.map((x) => (typeof x === 'string' ? { company: x } : x && typeof x === 'object' ? x : null)).filter(Boolean);
  }
  // Удалить отклики по { id | url | company [+ title] } → удалённые записи
  removeMatching(q = {}) {
    const ck = keyOf(q.company || ''), tl = low(q.title || '').trim(), url = low(q.url || '').trim();
    const hit = this.data.items.filter((x) => (q.id && x.id === q.id) || (url && low(x.url) === url)
      || (ck.length >= 2 && keyOf(x.company) === ck && (!tl || low(x.title).includes(tl))));
    if (!hit.length) return [];
    const ids = new Set(hit.map((x) => x.id));
    this.data.items = this.data.items.filter((x) => !ids.has(x.id));
    this.save();
    return hit;
  }
  seenBridge(id) { return this.data.bridgeSeen.includes(String(id)); }
  markBridge(id) { this.data.bridgeSeen.push(String(id)); this.data.bridgeSeen = this.data.bridgeSeen.slice(-200); this.save(); }
  exportJson() { return { applications: this.data.items.map(({ history, ...a }) => ({ ...a, status: STATUSES[a.status] })) }; }
}

// Голосом: «мои отклики», «покажи отклики», «статус откликов», «куда я откликался»
function parseJobsCmd(text) {
  const t = low(text).replace(/[.,!?…]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length > 80) return null;
  if (/(добав|запиш|внеси|удали|измени|поменяй|отметь)/.test(t)) return null; // это — к Claude
  if (/(мои|мої|покажи|статус\S*|список) (отклик|відгук)/.test(t) || /^(отклики|відгуки)$/.test(t) || /куда я (откликал|отправлял резюме)/.test(t)) return { action: 'show' };
  return null;
}

const sayStatus = (s) => ({ wait: 'в ожидании', review: 'на рассмотрении', reject: 'отказ' }[s] || 'в ожидании');
const addedText = (it) => `Отклик добавлен: ${it.site ? `на сайте ${it.site} ` : ''}вакансия ${it.title || '—'}${it.company ? ` в ${it.company}` : ''}, ${sayStatus(it.status)}.`;
const replyText = (it, verdict) => verdict === 'reject'
  ? `Ответ от ${it.company || 'компании'} по вакансии ${it.title}: к сожалению, отказ.`
  : verdict === 'review'
    ? `Ответ от ${it.company || 'компании'} по вакансии ${it.title}: заявку хотят рассмотреть — похоже, приглашают на следующий этап.`
    : verdict === 'viewed'
    ? `${it.company || 'Компания'}: ваш отклик на вакансию ${it.title} просмотрен. Ответа пока нет.`
    : `Пришло письмо от ${it.company || 'компании'} по вакансии ${it.title}. Посмотрите — по тексту не понял, это отказ или приглашение.`;

module.exports = { Applications, isDigest, normApp, normStatus, verdictOf, parseJobsCmd, siteOf, addedText, replyText, sayStatus, STATUSES, BRIDGE_SUBJECT };
