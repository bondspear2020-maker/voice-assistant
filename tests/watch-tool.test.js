const Module = require('module'); const orig = Module._load;
Module._load = function (req, ...a) { if (req === 'electron') return { app: { getPath: () => '/tmp' }, shell: {} }; return orig.call(this, req, ...a); };
const assert = require('assert');
const t = require(process.argv[2] + '/src/tools.js');
const tool = t.get('what_to_watch');
let got;
const ctx = { watch: {
  suggest: async (o) => { got = o; return { filters: 'Популярное', sections: [{ title: 'Фильмы', items: [{ title: 'А', year: 2020, url: 'u1' }] }, { title: 'Сериалы', items: [], note: 'нет жанра' }] }; },
  addByQuery: async (q, type) => ({ item: { title: 'Молодой Морс', type: 'tv', year: 2012 }, existed: false }),
  remove: (q) => (q === 'морс' ? { title: 'Молодой Морс' } : null), list: () => [] } };
(async () => {
  let r = await tool.run({ action: 'suggest', type: 'tv', genres: ['comedy'], year_from: 1990, year_to: 1999 }, ctx);
  assert.deepStrictEqual(got, { movies: false, tv: true, genres: ['comedy'], yearFrom: 1990, yearTo: 1999 });
  assert.match(r, /Фильмы \(1\): 1\. «А» 2020 u1/); assert.match(r, /Сериалы: ничего — нет жанра/);
  await tool.run({}, ctx); assert.deepStrictEqual(got, {});
  assert.match(await tool.run({ action: 'add_watching', query: 'молодой морс' }, ctx), /Добавил.*сериал «Молодой Морс» \(2012\)/);
  assert.match(await tool.run({ action: 'remove_watching', query: 'морс' }, ctx), /Убрал/);
  await assert.rejects(tool.run({ action: 'remove_watching', query: 'х' }, ctx), /нет в списке/);
  assert.match(await tool.run({ action: 'list_watching' }, ctx), /пуст/);
  console.log('what_to_watch: ок; инструментов всего', t.schemas().length);
})().catch((e) => { console.error(e); process.exit(1); });
