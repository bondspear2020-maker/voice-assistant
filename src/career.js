'use strict';
// Модуль «Карьера»: что требует рынок (вакансии DOU, Djinni, Work.ua, robota.ua) по уровням Trainee/Junior/Middle/Senior,
// что у владельца есть (навыки, уровни, документы-подтверждения, английский, опыт) и что подтянуть.
// Без ключей и без Claude: вакансии — открытые страницы и ленты сайтов, навыки — по словарю.
const fs = require('fs');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const LEVELS = [
  { id: 'trainee', label: 'Trainee', years: 0 },
  { id: 'junior', label: 'Junior', years: 1 },
  { id: 'middle', label: 'Middle', years: 3 },
  { id: 'senior', label: 'Senior', years: 5 }
];
const STACKS = [
  { id: 'php', label: 'PHP', dou: 'PHP', djinni: 'PHP', work: 'php', robota: 'php' },
  { id: 'node', label: 'Node.js', dou: 'Node.js', djinni: 'Node.js', work: 'node.js', robota: 'node.js' },
  { id: 'python', label: 'Python', dou: 'Python', djinni: 'Python', work: 'python', robota: 'python' },
  { id: 'java', label: 'Java', dou: 'Java', djinni: 'Java', work: 'java', robota: 'java' },
  { id: 'go', label: 'Go', dou: 'Golang', djinni: 'Golang', work: 'golang', robota: 'golang' },
  { id: 'dotnet', label: '.NET', dou: '.NET', djinni: '.NET', work: '.net', robota: '.net' },
  { id: 'ruby', label: 'Ruby', dou: 'Ruby', djinni: 'Ruby', work: 'ruby', robota: 'ruby' }
];
const SOURCES = [
  { id: 'dou', label: 'DOU' }, { id: 'djinni', label: 'Djinni' }, { id: 'work', label: 'Work.ua' }, { id: 'robota', label: 'robota.ua' }
];
const CEFR = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
const SKILL_LEVELS = [
  { id: 1, label: 'знаком' }, { id: 2, label: 'уверенно' }, { id: 3, label: 'эксперт' }
];

// Словарь навыков: [название, регэксп по тексту вакансии]. Регистр не важен.
const SKILLS = [
  ['PHP', /\bphp\s?\d?\b/], ['Laravel', /laravel/], ['Symfony', /symfony/], ['Yii', /\byii2?\b/], ['WordPress', /wordpress|\bwp\b/], ['Magento', /magento/], ['Composer', /\bcomposer\b/],
  ['Node.js', /node\.?js|\bnode\b/], ['Express', /express(\.js)?\b/], ['NestJS', /nest\.?js/], ['TypeScript', /typescript|\bts\b/], ['JavaScript', /javascript|(?<![.\w])js\b|es6/],
  ['Python', /python/], ['Django', /django/], ['FastAPI', /fastapi/], ['Flask', /\bflask\b/], ['Go', /golang|\bgo\b(?!\s*(to|through|live))/], ['Java', /\bjava\b(?!script)/], ['Spring', /\bspring\b/], ['.NET / C#', /\.net\b|c#|asp\.net/], ['Ruby / Rails', /\bruby\b|\brails\b/],
  ['SQL', /\bsql\b/], ['MySQL', /mysql|mariadb/], ['PostgreSQL', /postgres/], ['MongoDB', /mongo/], ['Redis', /redis/], ['Elasticsearch', /elastic/], ['ClickHouse', /clickhouse/],
  ['RabbitMQ', /rabbit/], ['Kafka', /kafka/], ['Docker', /docker/], ['Kubernetes', /kubernetes|\bk8s\b/], ['AWS', /\baws\b|amazon web services/], ['GCP', /\bgcp\b|google cloud/], ['Azure', /azure/],
  ['Linux', /linux|unix/], ['Nginx', /nginx/], ['Git', /\bgit\b|github|gitlab|bitbucket/], ['CI/CD', /ci\/cd|\bci\b|github actions|jenkins|gitlab ci/], ['Terraform', /terraform/],
  ['REST API', /\brest(ful)?\b/], ['GraphQL', /graphql/], ['gRPC', /grpc/], ['WebSockets', /websocket|socket\.io/], ['Microservices', /microservice|мікросервіс|микросервис/],
  ['OOP / SOLID', /\boop\b|\bsolid\b|ооп/], ['Design Patterns', /design pattern|патерн|паттерн/], ['Unit tests', /unit[\s-]?test|phpunit|jest|mocha|pytest|tdd/], ['Clean Architecture / DDD', /\bddd\b|clean architecture|domain[\s-]driven/],
  ['Queues / Async', /\bqueue|черг|очеред|async/], ['Caching', /\bcach|кеш|кэш/], ['Security / OAuth', /oauth|jwt|owasp|security/], ['High load', /high[\s-]?load|highload|високонавантаж|высоконагруж/],
  ['React', /\breact\b/], ['Vue', /\bvue/], ['Angular', /angular/], ['HTML / CSS', /\bhtml|\bcss\b/], ['AI / LLM', /\bllm\b|openai|chatgpt|\bai\b|machine learning|\bml\b/]
].map(([name, re]) => ({ name, re: new RegExp(re.source, 'i') }));

const DEFAULT_PROFILE = { stacks: ['php', 'node'], target: 'middle', years: 0, skills: [], languages: [{ name: 'Английский', level: 'B1', docs: [] }], sources: ['dou', 'djinni', 'work', 'robota'] };
const isEnglish = (name) => /англ|english|англій/i.test(String(name || ''));

function normProfile(p = {}) {
  const stackIds = new Set(STACKS.map((s) => s.id));
  const srcIds = new Set(SOURCES.map((s) => s.id));
  const doc = (d) => (d && d.file ? { file: String(d.file), name: String(d.name || 'документ').slice(0, 120), title: String(d.title || '').slice(0, 160) } : null);
  const stacks = [...new Set((Array.isArray(p.stacks) ? p.stacks : DEFAULT_PROFILE.stacks).filter((s) => stackIds.has(s)))];
  const sources = [...new Set((Array.isArray(p.sources) ? p.sources : DEFAULT_PROFILE.sources).filter((s) => srcIds.has(s)))];
  return {
    stacks: stacks.length ? stacks : DEFAULT_PROFILE.stacks.slice(),
    target: LEVELS.some((l) => l.id === p.target) ? p.target : DEFAULT_PROFILE.target,
    years: Math.max(0, Math.min(40, Number(p.years) || 0)),
    skills: (Array.isArray(p.skills) ? p.skills : []).filter((s) => s && String(s.name || '').trim()).map((s) => ({
      name: String(s.name).trim().slice(0, 60), level: [1, 2, 3].includes(Number(s.level)) ? Number(s.level) : 2,
      commercial: !!s.commercial,
      docs: (Array.isArray(s.docs) ? s.docs : []).map(doc).filter(Boolean)
    })),
    languages: (Array.isArray(p.languages) ? p.languages : DEFAULT_PROFILE.languages).filter((l) => l && String(l.name || '').trim()).map((l) => ({
      name: String(l.name).trim().slice(0, 40), level: CEFR.includes(l.level) ? l.level : 'B1',
      docs: (Array.isArray(l.docs) ? l.docs : []).map(doc).filter(Boolean)
    })),
    sources: sources.length ? sources : DEFAULT_PROFILE.sources.slice()
  };
}
// Английский — из списка языков (там же документ-подтверждение)
const englishLevel = (p) => { const l = p.languages.find((x) => isEnglish(x.name)); return l ? l.level : 'A1'; };

// ---------- Разбор текста вакансии ----------
const decode = (s) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const strip = (html) => decode(String(html || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

const ENG_WORDS = [[/pre[\s-]?intermediate/i, 'A2'], [/upper[\s-]?intermediate/i, 'B2'], [/\bintermediate/i, 'B1'], [/\badvanced|fluent/i, 'C1'], [/proficien|native/i, 'C2'], [/elementary/i, 'A2']];
// Английский: «English - B2», «B2+», «Upper-Intermediate», «англійська B1»
function englishOf(text) {
  const t = String(text || '');
  const m = /(english|англ\S*)[^.\n]{0,40}?\b([ABC][12])\b|\b([ABC][12])\+?\s*(english|англ)/i.exec(t);
  if (m) return (m[2] || m[3]).toUpperCase();
  if (/english|англ/i.test(t)) for (const [re, lvl] of ENG_WORDS) if (re.test(t)) return lvl;
  return null;
}
// Опыт: «3+ years», «від 2 років», «от 1 года», «2 years of experience», «Досвід від 1 року»
function yearsOf(text) {
  const t = String(text || '').toLowerCase();
  const m = /(\d+(?:[.,]\d)?)\s*\+?\s*(?:-\s*\d+\s*)?(?:years?|yrs?|рок|рік|год|лет)/.exec(t) || /(?:від|от|from|at least|minimum|min\.?)\s*(\d+(?:[.,]\d)?)\s*(?:years?|рок|рік|год|лет)/.exec(t);
  if (!m) return null;
  const n = parseFloat(m[1].replace(',', '.'));
  return n >= 0 && n <= 15 ? n : null;
}
// Уровень: по названию, иначе по опыту
function levelOf(title, years, hint) {
  const t = String(title || '').toLowerCase();
  if (/trainee|intern|стаж|стажер|стажист/.test(t)) return 'trainee';
  if (/junior|джун|молодш/.test(t)) return 'junior';
  if (/senior|lead|архитект|architect|сеньор|старш|principal|head/.test(t)) return 'senior';
  if (/middle|мідл|мидл/.test(t)) return 'middle';
  if (years != null) return years < 1 ? 'trainee' : years < 2 ? 'junior' : years < 5 ? 'middle' : 'senior';
  return hint || null;
}
function skillsOf(text) {
  const t = ' ' + String(text || '') + ' ';
  return SKILLS.filter((s) => s.re.test(t)).map((s) => s.name);
}
function analyzeVacancy({ title, text, source, url, stack, hint }) {
  const full = `${title || ''}. ${text || ''}`;
  const years = yearsOf(full);
  return { title: String(title || '').slice(0, 200), url, source, stack, level: levelOf(title, years, hint), years, english: englishOf(full), skills: skillsOf(full) };
}

// ---------- Источники ----------
const DOU_EXP = { '0-1': 'junior', '1-3': 'middle', '3-5': 'middle', '5plus': 'senior' };
function parseRss(xml) {
  return [...String(xml || '').matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const tag = (n) => { const r = new RegExp(`<${n}>([\\s\\S]*?)<\\/${n}>`).exec(m[1]); return r ? r[1].replace(/^<!\[CDATA\[|\]\]>$/g, '') : ''; };
    return { title: decode(tag('title')), link: decode(tag('link')), html: decode(tag('description')) };
  });
}
// Djinni: карточки списка (ссылка /jobs/123-slug/, строка «N years of experience · English - B2», описание)
function parseDjinni(html) {
  const out = [];
  const re = /href="(\/jobs\/(\d+)-[^"#?]+\/)"[^>]*>([\s\S]*?)<\/a>/g;
  const seen = new Set();
  let m;
  const ids = [];
  while ((m = re.exec(html))) { if (!seen.has(m[2])) { seen.add(m[2]); ids.push({ href: m[1], id: m[2], title: strip(m[3]), at: m.index }); } }
  for (let i = 0; i < ids.length; i++) {
    const chunk = html.slice(ids[i].at, i + 1 < ids.length ? ids[i + 1].at : ids[i].at + 8000);
    out.push({ title: ids[i].title, link: 'https://djinni.co' + ids[i].href, text: strip(chunk) });
  }
  return out;
}
const parseWorkList = (html) => [...new Set([...String(html || '').matchAll(/href="\/jobs\/(\d{5,})\/"/g)].map((m) => m[1]))].map((id) => `https://www.work.ua/jobs/${id}/`);
function parseWorkJob(html) {
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const desc = /id="job-description"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
  return { title: strip(h1 ? h1[1] : ''), text: strip(desc ? desc[1] : html).slice(0, 12000) };
}

class CareerMarket {
  constructor(file, { fetchImpl, now = () => Date.now(), gap = 500 } = {}) {
    this.file = file;
    this.fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    this.now = now;
    this.gap = gap;
    this.data = this._load();
  }
  _load() { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (_) { return { at: 0, vacancies: [], errors: {} }; } }
  _save() { try { fs.writeFileSync(this.file, JSON.stringify(this.data)); } catch (_) {} }
  async _get(url, json = false) {
    const res = await this.fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'uk,ru;q=0.8,en;q=0.6', accept: json ? 'application/json' : 'text/html,application/xml;q=0.9,*/*;q=0.8' }, signal: AbortSignal.timeout(25000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = json ? await res.json() : await res.text();
    if (this.gap) await new Promise((r) => setTimeout(r, this.gap));
    return body;
  }

  async _dou(st) {
    const out = [];
    for (const exp of Object.keys(DOU_EXP)) {
      const items = parseRss(await this._get(`https://jobs.dou.ua/vacancies/feeds/?category=${encodeURIComponent(st.dou)}&exp=${exp}`));
      for (const it of items) out.push(analyzeVacancy({ title: it.title.replace(/\s+в\s+[^,]+(,.*)?$/, ''), text: strip(it.html), url: it.link.replace(/\?.*$/, ''), source: 'dou', stack: st.id, hint: DOU_EXP[exp] }));
    }
    return out;
  }
  async _djinni(st) {
    const out = [];
    for (const [exp, hint] of [['no_exp', 'trainee'], ['1y', 'junior'], ['2y', 'middle'], ['3y', 'middle'], ['5y', 'senior']]) {
      const cards = parseDjinni(await this._get(`https://djinni.co/jobs/?primary_keyword=${encodeURIComponent(st.djinni)}&exp_level=${exp}`));
      for (const c of cards) out.push(analyzeVacancy({ title: c.title, text: c.text, url: c.link, source: 'djinni', stack: st.id, hint }));
    }
    return out;
  }
  async _work(st, limit = 15) {
    const links = parseWorkList(await this._get(`https://www.work.ua/jobs-${encodeURIComponent(st.work)}/`)).slice(0, limit);
    const out = [];
    for (const url of links) {
      try { const j = parseWorkJob(await this._get(url)); out.push(analyzeVacancy({ ...j, url, source: 'work', stack: st.id })); } catch (_) {}
    }
    return out;
  }
  async _robota(st) {
    const out = [];
    for (let page = 0; page < 2; page++) {
      const j = await this._get(`https://api.robota.ua/vacancy/search?keyWords=${encodeURIComponent(st.robota)}&page=${page}`, true);
      for (const d of j.documents || []) {
        let text = d.shortDescription || '';
        try { const full = await this._get(`https://api.robota.ua/vacancy?id=${d.id}`, true); if (full && full.description) text = strip(full.description); } catch (_) {}
        out.push(analyzeVacancy({ title: d.name, text, url: `https://robota.ua/company${d.notebookId}/vacancy${d.id}`, source: 'robota', stack: st.id }));
      }
      if (!j.documents || (page + 1) * (j.count || 20) >= (j.total || 0)) break;
    }
    return out;
  }

  // Обновить вакансии по стекам и источникам. onProgress(text) — для строки состояния.
  async refresh(profile, onProgress = () => {}) {
    const p = normProfile(profile);
    const all = [], errors = {};
    for (const sid of p.stacks) {
      const st = STACKS.find((s) => s.id === sid);
      for (const src of p.sources) {
        onProgress(`${SOURCES.find((s) => s.id === src).label}: ${st.label}…`);
        try { all.push(...(await this['_' + src](st))); } catch (e) { errors[src] = (errors[src] ? errors[src] + '; ' : '') + `${st.label}: ${e.message}`; }
      }
    }
    // без повторов (одна вакансия в нескольких выборках)
    const seen = new Set();
    const vacancies = all.filter((v) => v.level && v.url && !seen.has(v.url) && seen.add(v.url));
    this.data = { at: this.now(), stacks: p.stacks, sources: p.sources, vacancies, errors };
    this._save();
    return this.data;
  }
}

// ---------- Анализ: рынок против профиля ----------
const cefrN = (l) => CEFR.indexOf(l);
function analyze(profile, market) {
  const p = normProfile(profile);
  const vac = (market && market.vacancies || []).filter((v) => p.stacks.includes(v.stack));
  const mine = new Map(p.skills.map((s) => [s.name.toLowerCase(), s]));
  const has = (name) => mine.get(name.toLowerCase());
  const levels = LEVELS.map((L) => {
    const own = vac.filter((v) => v.level === L.id);
    // вакансий этого уровня нет — считаем по всем вакансиям стека, чтобы процент был у каждого уровня
    const estimated = !own.length && vac.length > 0;
    const vs = estimated ? vac : own;
    const n = vs.length;
    const freq = {};
    for (const v of vs) for (const s of v.skills) freq[s] = (freq[s] || 0) + 1;
    const top = Object.entries(freq).map(([name, c]) => ({ name, pct: Math.round((c / n) * 100) })).filter((x) => x.pct >= 10).sort((a, b) => b.pct - a.pct).slice(0, 15)
      .map((x) => { const s = has(x.name); return { ...x, my: !s ? null : s.docs.length ? 'confirmed' : 'has', com: !!(s && s.commercial) }; });
    // английский: чаще всего встречающийся уровень
    const eng = {};
    for (const v of vs) if (v.english) eng[v.english] = (eng[v.english] || 0) + 1;
    const english = Object.entries(eng).sort((a, b) => b[1] - a[1])[0];
    const yrs = vs.map((v) => v.years).filter((y) => y != null).sort((a, b) => a - b);
    const years = !estimated && yrs.length ? yrs[Math.floor(yrs.length / 2)] : L.years;
    // совпадение: доля «веса» популярных навыков, которые у вас есть (с документом или без)
    const total = top.reduce((a, x) => a + x.pct, 0) || 1;
    const got = top.reduce((a, x) => a + (x.my ? x.pct : 0), 0);
    const match = n ? Math.round((got / total) * 100) : null;
    // английский мешает, только если уровень выше вашего требуют в половине вакансий и больше
    const myEng = englishLevel(p);
    const engAbove = n ? Math.round((vs.filter((v) => v.english && cefrN(v.english) > cefrN(myEng)).length / n) * 100) : 0;
    const engOk = engAbove < 50;
    const yearsOk = p.years >= Math.max(0, years - 0.5);
    const verdict = !n ? 'nodata' : match >= 70 && engOk && yearsOk ? 'yes' : match >= 50 && (engOk || yearsOk) ? 'almost' : 'no';
    // почему не «можно рассчитывать» — понятным текстом
    const reasons = [];
    if (n && match < 70) reasons.push(`навыков ${match}% — нужно от 70%`);
    if (n && !engOk) reasons.push(`английский: в ${engAbove}% вакансий нужен выше ${myEng}`);
    if (n && !yearsOk) reasons.push(`опыт: обычно ~${years} г., у вас ${p.years}`);
    const few = !estimated && n > 0 && n < 10;
    const missing = top.filter((x) => !has(x.name)).slice(0, 6);
    const unconfirmed = top.filter((x) => { const s = has(x.name); return s && !s.docs.length; }).slice(0, 6);
    const noCommercial = top.filter((x) => x.my && !x.com).slice(0, 6);
    return {
      id: L.id, label: L.label, count: own.length, estimated, top, english: english ? english[0] : null, englishShare: english ? Math.round((english[1] / n) * 100) : 0,
      years, match, engOk, engAbove, yearsOk, verdict, reasons, few, missing, unconfirmed, noCommercial,
      sources: SOURCES.map((s) => ({ id: s.id, label: s.label, n: vs.filter((v) => v.source === s.id).length })).filter((s) => s.n)
    };
  });
  // что подтянуть для цели — и чего не хватает «рынку в целом»
  const target = levels.find((l) => l.id === p.target);
  const confirmed = p.skills.filter((s) => s.docs.length).length;
  return {
    at: market && market.at || 0, stacks: p.stacks.map((s) => STACKS.find((x) => x.id === s).label), total: vac.length, errors: market && market.errors || {},
    me: { years: p.years, english: englishLevel(p), englishConfirmed: !!(p.languages.find((x) => isEnglish(x.name)) || { docs: [] }).docs.length, commercial: p.skills.filter((s) => s.commercial).length, skills: p.skills.map((s) => ({ name: s.name, level: s.level, commercial: s.commercial, confirmed: s.docs.length > 0, docs: s.docs.map((d) => d.title || d.name) })), languages: p.languages, confirmed },
    target: p.target, levels,
    improve: target ? [
      ...target.missing.map((x) => ({ kind: 'learn', name: x.name, pct: x.pct })),
      ...(target.engOk || !target.english ? [] : [{ kind: 'english', name: `Английский ${target.english}`, pct: target.engAbove }]),
      ...target.noCommercial.slice(0, 3).map((x) => ({ kind: 'commercial', name: x.name, pct: x.pct })),
      ...target.unconfirmed.slice(0, 3).map((x) => ({ kind: 'confirm', name: x.name, pct: x.pct }))
    ] : []
  };
}

// «Покажи карьеру», «моя карьера», «что подтянуть», «обнови вакансии»
function parseCareer(text) {
  const t = String(text || '').toLowerCase().replace(/ё/g, 'е').replace(/[?!.,]/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.split(' ').length > 8) return null;
  if (/(обнови|обновить|собери|проверь)\s+(вакансии|рынок|карьер)/.test(t)) return { action: 'refresh' };
  if (/(покажи|открой|моя|мою|дашборд|статистик\S*)\s*(мою\s+)?карьер|^карьера$|что\s+(мне\s+)?(подтянуть|выучить|изучить)|(мои|покажи)\s+(скиллы|навыки)|на\s+что\s+(я\s+)?могу\s+рассчитывать/.test(t)) return { action: 'show' };
  return null;
}

// Страница «Обо мне» для показа (сохранить как PDF — печать в браузере)
function pageHtml(a, name = '') {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const lvl = (n) => SKILL_LEVELS.find((x) => x.id === n).label;
  const verdict = { yes: 'можно рассчитывать', almost: 'почти', no: 'пока рано', nodata: 'нет данных' };
  const date = a.at ? new Date(a.at).toLocaleDateString('ru-RU') : '—';
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>Карьера${name ? ' — ' + esc(name) : ''}</title><style>
body{font:15px/1.55 system-ui,Segoe UI,sans-serif;color:#1c1f24;max-width:820px;margin:40px auto;padding:0 24px}
h1{font-size:26px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 10px;border-bottom:1px solid #e3e6ea;padding-bottom:6px}
.muted{color:#6b7280}.chips{display:flex;flex-wrap:wrap;gap:6px}.chip{border:1px solid #d6dae0;border-radius:999px;padding:3px 10px;font-size:13px}
.chip.ok{border-color:#2f9e6e;background:#eefaf4}.lv{margin:10px 0}.lv b{display:inline-block;width:80px}.bar{display:inline-block;width:220px;height:8px;background:#eceef1;border-radius:4px;vertical-align:middle;margin:0 10px}
.bar i{display:block;height:100%;border-radius:4px;background:#2f9e6e}.v-almost .bar i{background:#d9a21b}.v-no .bar i{background:#c0504d}
.sk{display:flex;flex-wrap:wrap;gap:4px;margin:6px 0 0 80px}.sk span{font-size:12px;border:1px solid #e3e6ea;border-radius:999px;padding:1px 8px;color:#9aa1ab}.sk .has{color:#1c1f24;border-color:#9aa1ab}.sk .confirmed{color:#1d7a52;border-color:#2f9e6e;background:#eefaf4}
ul{margin:6px 0;padding-left:20px}@media print{body{margin:0}}</style></head><body>
<h1>${name ? esc(name) : 'Обо мне'}</h1><div class="muted">Backend: ${esc(a.stacks.join(', '))} · опыт ${a.me.years} ${a.me.years === 1 ? 'год' : a.me.years > 1 && a.me.years < 5 ? 'года' : 'лет'} · английский ${esc(a.me.english)}</div>
<h2>Навыки</h2><div class="chips">${a.me.skills.map((s) => `<span class="chip${s.confirmed ? ' ok' : ''}">${esc(s.name)} · ${lvl(s.level)}${s.commercial ? ' · коммерческий опыт 💼' : ''} · ${s.confirmed ? 'подтверждено ✓' : 'есть'}</span>`).join('') || '<span class="muted">не указаны</span>'}</div>
${a.me.skills.some((s) => s.confirmed) ? `<h2>Документы</h2><ul>${a.me.skills.filter((s) => s.confirmed).map((s) => `<li><b>${esc(s.name)}</b>: ${s.docs.map(esc).join(', ')}</li>`).join('')}${a.me.languages.filter((l) => l.docs.length).map((l) => `<li><b>${esc(l.name)} ${esc(l.level)}</b>: ${l.docs.map((d) => esc(d.title || d.name)).join(', ')}</li>`).join('')}</ul>` : ''}
${a.me.languages.length ? `<h2>Языки</h2><div class="chips">${a.me.languages.map((l) => `<span class="chip${l.docs.length ? ' ok' : ''}">${esc(l.name)} ${esc(l.level)}${l.docs.length ? ' ✓' : ''}</span>`).join('')}</div>` : ''}
<h2>Соответствие рынку</h2><div class="muted">По ${a.total} вакансиям украинских сайтов на ${date}</div>
${a.levels.map((l) => `<div class="lv v-${l.verdict}"><b>${l.label}</b><span class="bar"><i style="width:${l.match || 0}%"></i></span>${l.match == null ? 'нет данных' : 'навыки ' + l.match + '% · ' + verdict[l.verdict]}${l.reasons.length ? `<div class="muted" style="margin-left:80px;font-size:13px">${l.reasons.map(esc).join(' · ')}</div>` : ''}<div class="sk">${l.top.map((x) => `<span class="${x.my || ''}">${esc(x.name)} ${x.pct}%${x.com ? ' 💼' : ''}${x.my === 'confirmed' ? ' ✓' : ''}</span>`).join('')}</div></div>`).join('')}
<div class="muted" style="font-size:13px;margin-top:8px">% у навыка — доля вакансий, где его требуют. Зелёный ✓ — подтверждено документом, 💼 — коммерческий опыт, обведён — есть, серый — нет.</div>
</body></html>`;
}

module.exports = { LEVELS, STACKS, SOURCES, CEFR, SKILL_LEVELS, SKILLS, normProfile, englishOf, yearsOf, levelOf, skillsOf, analyzeVacancy, parseRss, parseDjinni, parseWorkList, parseWorkJob, CareerMarket, analyze, parseCareer, pageHtml };
