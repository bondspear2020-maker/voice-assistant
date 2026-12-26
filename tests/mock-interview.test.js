// Тестовое собеседование: навыки из требований отклика → вопросы банка → «Готов / Не готов» → процент готовности.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const APP = process.argv[2];
const M = require(APP + '/src/mock-interview.js');

const job = { company: 'Dobrobut Digital', title: 'Backend Developer', requirements: 'PHP 8.2+, Laravel 2+ года; ООП, SOLID; REST API; MySQL (индексы), Redis; Docker' };
const skills = M.jobSkills(job);
assert.deepStrictEqual(skills, ['PHP', 'Laravel', 'MySQL', 'Redis', 'Docker', 'REST API', 'OOP / SOLID'], 'навыки из требований');
assert.deepStrictEqual(M.jobSkills({ title: 'Менеджер', requirements: 'общительность' }), [], 'нет навыков — пусто');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-'));
const file = path.join(dir, 'mock.json');
let r = 0; const mi = new M.MockInterview(file, { now: () => Date.UTC(2026, 11, 25), random: () => (r = (r * 9301 + 49297) % 233280) / 233280 });
let st = mi.jobStats(job);
assert.strictEqual(st.pct, 0); assert.strictEqual(st.level, 0); assert.ok(st.total > 50);

const s = mi.session(job, 14);
assert.strictEqual(s.items.length, 14, 'сколько просили');
assert.deepStrictEqual([...new Set(s.items.map((q) => q.skill))].sort(), [...skills].sort(), 'поровну по всем навыкам');
assert.strictEqual(new Set(s.items.map((q) => q.id)).size, 14, 'без повторов');
assert.ok(s.items.every((q) => q.q && q.a), 'вопрос и ответ');

for (const q of s.items.slice(0, 10)) assert.ok(mi.mark(q.id, true));
mi.mark(s.items[10].id, false);
assert.strictEqual(mi.mark('нет-такого', true), false, 'чужой id не пишем');
st = mi.jobStats(job);
assert.strictEqual(st.ok, 10); assert.strictEqual(st.pct, Math.round(10 / st.total * 100));

// следующая сессия: сначала «не готов», потом новые, «готов» — в конце
const s2 = mi.session(job, 14);
const bad = s.items[10];
assert.strictEqual(s2.items.find((q) => q.skill === bad.skill).id, bad.id, '«не готов» — первым в своём навыке');
assert.ok(!s2.items.some((q) => mi.ready(q.id)), 'готовые не повторяются, пока есть новые');

// отметки сохраняются
assert.strictEqual(new M.MockInterview(file).jobStats(job).ok, 10);
assert.strictEqual(M.levelOf(29), 0); assert.strictEqual(M.levelOf(55), 50); assert.strictEqual(M.levelOf(100), 100);

// всё «Готов» → 100%
for (const sk of skills) for (const q of M.questionsOf(sk)) mi.mark(q.id, true);
assert.strictEqual(mi.jobStats(job).pct, 100); assert.strictEqual(mi.jobStats(job).level, 100);

// письмо для таблицы
const m = M.readinessMail([job], [mi.jobStats(job)]);
assert.strictEqual(m.subject, '[VoiceAssistant] Готовность');
const j = JSON.parse(m.text.match(/```json\n([\s\S]*?)```/)[1]);
assert.deepStrictEqual(j.readiness[0], { company: 'Dobrobut Digital', title: 'Backend Developer', url: '', readiness: 100, level: '100%' });
// синхронизация между компьютерами: письмо несёт отметки, другой компьютер их подтягивает
const marks = M.parseMarks(M.readinessMail([job], [mi.jobStats(job)], mi.data.marks).text);
assert.strictEqual(Object.keys(marks).length, Object.keys(mi.data.marks).length, 'все отметки в письме');
const other = new M.MockInterview(path.join(dir, 'other.json'));
assert.strictEqual(other.jobStats(job).pct, 0);
assert.strictEqual(other.merge(marks), Object.keys(marks).length);
assert.strictEqual(other.jobStats(job).pct, 100, 'на другом компьютере та же готовность');
assert.strictEqual(other.merge(marks), 0, 'повторно — ничего');
const id0 = Object.keys(marks)[0];
other.data.marks[id0] = { ok: false, at: '2027-01-01T00:00:00.000Z' };   // здесь отметили позже
assert.strictEqual(other.merge({ [id0]: { ok: true, at: '2026-12-25T00:00:00.000Z' } }), 0, 'старая отметка не затирает новую');
assert.strictEqual(other.ready(id0), false);
assert.strictEqual(other.merge({ 'плохой id': { ok: true, at: 'z' } }), 0);
assert.deepStrictEqual(M.parseMarks('без json'), {});
other.markPulled('5|x'); assert.ok(new M.MockInterview(path.join(dir, 'other.json')).pulled('5|x'));
console.log('Тестовое собеседование: всё в порядке.');
