// Кэш команд: запрос → ответ (локальная модель, Claude, действия), очистка неповторённых.
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { CommandCache } = require(process.argv[2] + '/src/command-cache.js');
let now = Date.parse('2026-12-06T12:00:00Z');
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-')), 'c.json');
const c = new CommandCache(file, { now: () => now });

// ответ локальной модели запоминается и находится по той же фразе (регистр и знаки не важны)
assert.ok(c.rememberAnswer('Как называется эта языковая модель?', { answer: 'Я локальная модель Qwen.', gender: 'female', source: 'qwen:qwen3:4b-instruct', speech: 'sentences' }));
const hit = c.lookup('как называется эта языковая модель', 'female');
assert.strictEqual(hit.answer, 'Я локальная модель Qwen.'); assert.deepStrictEqual(hit.actions, []); assert.strictEqual(hit.speech, 'sentences');
assert.strictEqual(c.lookup('как называется эта языковая модель', 'male'), null); // «ответила/ответил»

// Claude без инструментов — тоже ответ; с действиями — как раньше
assert.ok(c.remember('Сколько будет 15% от 2400?', { calls: [], answer: '360.', gender: 'female' }));
assert.strictEqual(c.lookup('сколько будет 15% от 2400', 'female').source, 'claude');
assert.ok(c.remember('Открой проводник', { calls: [{ name: 'open_explorer', input: {} }], answer: 'Проводник открыт.', gender: 'female' }));
assert.strictEqual(c.lookup('открой проводник', 'female').actions[0].name, 'open_explorer');

// не запоминаем то, что зависит от времени и свежих данных, и отсылки к разговору
for (const q of ['Который час?', 'Какая погода завтра?', 'Какое сегодня число?', 'Какой курс доллара?', 'Закрой его'])
  assert.ok(!c.rememberAnswer(q, { answer: 'x', gender: 'female', source: 'claude' }), q);

// неповторённые удаляются через N дней, повторённые остаются
c.markHit(hit.key);
now += 8 * 86400000;
assert.strictEqual(c.prune(7), 2); // «сколько будет…» и «открой проводник» не повторялись
assert.deepStrictEqual(c.list().map((e) => e.text), ['Как называется эта языковая модель?']);
assert.strictEqual(c.prune(0), 0); // «никогда»
// повторное сохранение не сбрасывает счётчик повторов
c.rememberAnswer('Как называется эта языковая модель?', { answer: 'Я Qwen.', gender: 'female', source: 'qwen:m' });
assert.strictEqual(c.list()[0].hits, 1);
// после перезапуска — с диска
assert.strictEqual(new CommandCache(file).list().length, 1);
// ответы локальной модели на команды-действия — выдумка: не запоминаем, а старые удаляем при загрузке
const { isCommand } = require(process.argv[2] + '/src/command-cache.js');
assert.ok(isCommand('Открой проводник.') && isCommand('слушай, закрой хром') && !isCommand('напиши поздравление маме') && !isCommand('что такое проводник'));
assert.ok(!c.rememberAnswer('Открой проводник.', { answer: 'Проводник открыт.', gender: 'female', source: 'qwen:m' }));
assert.ok(!c.rememberAnswer('Что делать с котом?', { answer: 'Напоминание сохранено.', gender: 'female', source: 'qwen:m' }));
const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
raw['открой проводник'] = { text: 'Открой проводник.', actions: [], answer: 'Проводник открыт.', gender: 'female', source: 'qwen:m', hits: 1 };
fs.writeFileSync(file, JSON.stringify(raw));
assert.ok(!new CommandCache(file).list().some((e) => e.text === 'Открой проводник.'));
console.log('cache: ok');
