#!/usr/bin/env node
'use strict';
// Готовность строк таблицы «Отклики на вакансии» — по навыкам из требований, как считает программа.
// Отметки берутся из последнего письма «[VoiceAssistant] Готовность» (поле marks в ```json```).
//
//   node tools/readiness.js <письмо.txt | marks.json> <rows.json>
//
// rows.json — массив строк таблицы: [{ "row": 68, "company": "…", "title": "…", "requirements": "…", "improve": "…" }]
// Вывод — JSON: [{ row, company, title, readiness, skills: { навык: % } }]; без отметок — readiness 0.
const fs = require('fs');
const path = require('path');
const M = require(path.join(__dirname, '..', 'src', 'mock-interview.js'));

const [marksFile, rowsFile] = process.argv.slice(2);
if (!rowsFile) { console.error('Использование: node tools/readiness.js <письмо.txt|marks.json> <rows.json>'); process.exit(1); }
let marks = {};
if (marksFile && marksFile !== '-' && fs.existsSync(marksFile)) {
  const text = fs.readFileSync(marksFile, 'utf8');
  try { const d = JSON.parse(text); marks = d.marks || d; } catch { marks = M.parseMarks(text); }
}
const mi = new M.MockInterview(null); mi.merge(marks);
const rows = JSON.parse(fs.readFileSync(rowsFile, 'utf8'));
const out = rows.map((r) => {
  const st = mi.jobStats(r);
  return { row: r.row, company: r.company, title: r.title, readiness: st.pct, skills: Object.fromEntries(st.skills.map((x) => [x.skill, x.pct])) };
});
console.log(JSON.stringify(out, null, 2));
