'use strict';
// «Тестовое собеседование» по отклику: работа → навыки из её требований (skillsOf из career.js) → вопросы из банка.
// Владелец сам отмечает «Готов» / «Не готов»; готовность к работе — доля вопросов её навыков, отмеченных «Готов».
const fs = require('fs');
const crypto = require('crypto');
const { BANK } = require('./interview-bank');
const { skillsOf } = require('./career');

const LEVELS = [0, 30, 50, 70, 100]; // ступени для пик-листа в таблице: процент округляется вниз до ступени
const READY_SUBJECT = '[VoiceAssistant] Готовность';
const qid = (skill, q) => crypto.createHash('sha1').update(skill + '|' + q).digest('hex').slice(0, 12);

// Все вопросы навыка с устойчивыми id
function questionsOf(skill) {
  return (BANK[skill] || []).map(([level, q, a]) => ({ id: qid(skill, q), skill, level, q, a }));
}
// Навыки работы: из названия, требований и «что подтянуть»; только те, по которым есть вопросы
function jobSkills(job = {}) {
  const text = [job.title, job.requirements, job.improve].filter(Boolean).join('; ');
  return skillsOf(text).filter((s) => BANK[s] && BANK[s].length);
}
const levelOf = (pct) => LEVELS.filter((l) => pct >= l).pop();

class MockInterview {
  constructor(file, { now = () => Date.now(), random = Math.random } = {}) {
    this.file = file; this.now = now; this.random = random;
    this.data = { marks: {}, pulled: [] };
    if (file) try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (d && typeof d.marks === 'object') this.data.marks = d.marks;
      if (d && Array.isArray(d.pulled)) this.data.pulled = d.pulled;
    } catch {}
  }
  save() { if (!this.file) return; try { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); } catch (e) { console.log('mock interview: ' + e.message); } }
  ready(id) { const m = this.data.marks[id]; return !!(m && m.ok); }
  // Готовность: по навыку и по работе целиком. pct — от всех вопросов этих навыков в банке
  skillStats(skill) {
    const qs = questionsOf(skill); const ok = qs.filter((q) => this.ready(q.id)).length;
    const seen = qs.filter((q) => this.data.marks[q.id]).length;
    return { skill, total: qs.length, ok, seen, pct: qs.length ? Math.round(ok / qs.length * 100) : 0 };
  }
  jobStats(job) {
    const skills = jobSkills(job).map((s) => this.skillStats(s));
    const total = skills.reduce((s, x) => s + x.total, 0), ok = skills.reduce((s, x) => s + x.ok, 0);
    const pct = total ? Math.round(ok / total * 100) : 0;
    return { skills, total, ok, pct, level: levelOf(pct) };
  }
  // Сессия: count вопросов поровну по навыкам; сначала те, что ещё не отмечены «Готов» (неотвеченные — первыми)
  session(job, count = 15) {
    const skills = jobSkills(job);
    if (!skills.length) return { skills, items: [] };
    const pools = skills.map((s) => {
      const qs = questionsOf(s).map((q) => ({ q, r: this.random() }));
      const rank = (x) => (this.ready(x.q.id) ? 2 : this.data.marks[x.q.id] ? 0 : 1); // «не готов» — первыми, потом новые, потом готовые
      return qs.sort((a, b) => rank(a) - rank(b) || a.q.level - b.q.level || a.r - b.r).map((x) => x.q);
    });
    const items = [];
    for (let i = 0; items.length < count && pools.some((p) => p.length); i = (i + 1) % pools.length) {
      const q = pools[i].shift(); if (q) items.push(q);
    }
    return { skills, items };
  }
  mark(id, ok) {
    const known = Object.keys(BANK).some((s) => questionsOf(s).some((q) => q.id === id));
    if (!known) return false;
    this.data.marks[id] = { ok: !!ok, at: new Date(this.now()).toISOString() };
    this.save();
    return true;
  }
  // Синхронизация между компьютерами: отметки приходят письмом «Готовность»; новее — побеждает
  merge(marks) {
    let n = 0;
    for (const [id, m] of Object.entries(marks || {})) {
      if (!/^[0-9a-f]{12}$/.test(id) || !m || typeof m !== 'object') continue;
      const at = String(m.at || ''), cur = this.data.marks[id];
      if (!cur || at > String(cur.at || '')) { this.data.marks[id] = { ok: !!m.ok, at }; n++; }
    }
    if (n) this.save();
    return n;
  }
  pulled(key) { return this.data.pulled.includes(String(key)); }
  markPulled(key) { this.data.pulled.push(String(key)); this.data.pulled = this.data.pulled.slice(-100); this.save(); }
  reset(job) { for (const s of jobSkills(job)) for (const q of questionsOf(s)) delete this.data.marks[q.id]; this.save(); }
}

// Письмо-мост обратно в таблицу: Claude по просьбе владельца переносит «Готовность» в артефакт
function readinessMail(jobs, stats, marks = {}) {
  // готовность по навыкам — по ней Claude заполняет «Готовность» и у новых строк таблицы
  const tmp = new MockInterview(null); tmp.data.marks = marks || {};
  const skills = {};
  for (const sk of Object.keys(BANK)) { const st = tmp.skillStats(sk); if (st.seen) skills[sk] = st.pct; }
  const rows = jobs.map((j, i) => ({ company: j.company || '', title: j.title || '', url: j.url || '', readiness: stats[i].pct, level: stats[i].level + '%' }));
  return {
    subject: READY_SUBJECT,
    text: 'Готовность к собеседованиям (из голосового помощника):\n'
      + rows.map((r) => `• ${r.company} — ${r.title}: ${r.readiness}%`).join('\n')
      + '\n\n```json\n' + JSON.stringify({ readiness: rows, skills, marks }) + '\n```\n'
  };
}

// Отметки из письма «Готовность» (```json … ``` с полем marks) или {}
function parseMarks(text) {
  const m = String(text || '').match(/```(?:json)?\s*([\s\S]*?)```/);
  if (!m) return {};
  try { const d = JSON.parse(m[1]); return d && typeof d.marks === 'object' && !Array.isArray(d.marks) ? d.marks : {}; } catch { return {}; }
}

module.exports = { parseMarks, MockInterview, jobSkills, questionsOf, levelOf, readinessMail, LEVELS, READY_SUBJECT };
