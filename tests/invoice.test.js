// Модуль «Оплаты»: форматы, подготовка инвойса, вызов Apps Script (подменный fetch), инструмент агента.
const assert = require('assert');
const APP = process.argv[2];
const Module = require('module'); const orig = Module._load;
Module._load = function (req, ...a) { if (req === 'electron') return { app: { getPath: () => '/tmp' }, shell: { openExternal: async () => {} } }; return orig.call(this, req, ...a); };
const inv = require(APP + '/src/invoice.js');
const tools = require(APP + '/src/tools.js');

(async () => {
  // даты и суммы
  assert.strictEqual(inv.formatDate('2026-12-01'), '1 Dec 2026');
  assert.strictEqual(inv.formatDate('2026-12-01', 'dd.mm.yyyy'), '01.12.2026');
  assert.strictEqual(inv.formatDate('2026-12-01', 'mon d, yyyy'), 'Dec 1, 2026');
  assert.strictEqual(inv.formatDate('2026-12-01', 'mm/dd/yyyy'), '12/01/2026');
  assert.throws(() => inv.formatDate('2026-02-30'), /Такой даты нет/);
  assert.strictEqual(inv.formatSum(1250.5), '1250,50');
  assert.strictEqual(inv.formatSum(1250.5, 'space-comma'), '1 250,50');
  assert.strictEqual(inv.formatSum('1,250.50', 'comma-dot'), '1,250.50');
  assert.strictEqual(inv.formatSum('500', 'plain-dot'), '500.00');
  assert.strictEqual(inv.parseSum('1 250,5'), 1250.5);
  assert.throws(() => inv.formatSum(0), /больше нуля/);

  // подготовка: метки владельца, номер по порядку, адрес по умолчанию
  const cfg = { to: 'client@crmoz.com', nextNo: 48 };
  const p = inv.prepare(cfg, { start: '2026-12-01', due: '2026-12-31', amount: 500 });
  // форматы владельца по умолчанию: 1000,00 · 4 Dec 2026 · INV-ДДММГГГГ по дате инвойса
  assert.deepStrictEqual(p.fields, { INVNO: 'INV-01122026', SD: '1 Dec 2026', DD: '31 Dec 2026', SUM: '500,00' });
  assert.strictEqual(inv.prepare(cfg, { start: '2026-12-04', due: '2026-12-04', amount: 1000 }).fields.SUM, '1000,00');
  assert.strictEqual(inv.prepare(cfg, { start: '2026-12-04', amount: 1000 }).fields.INVNO, 'INV-04122026');
  { const q = inv.prepare(cfg, { amount: 7 }, new Date(2026, 11, 4)); assert.strictEqual(q.fields.SD, '4 Dec 2026'); assert.strictEqual(q.fields.DD, '4 Dec 2026'); assert.strictEqual(q.no, 'INV-04122026'); }
  assert.strictEqual(inv.prepare({ ...cfg, noMode: 'seq', noPrefix: '' }, { start: '2026-12-01', amount: 1 }).no, '48');
  assert.strictEqual(p.to, 'client@crmoz.com');
  assert.strictEqual(p.subject, 'Invoice INV-01122026');
  assert.ok(p.body.includes('500,00 USD') && p.body.includes('31 Dec 2026'));
  assert.strictEqual(inv.prepare(cfg, { start: '2026-12-01', due: '2026-12-31', amount: 1, number: 'A-7', to: 'x@y.io' }).no, 'A-7');
  assert.throws(() => inv.prepare(cfg, { start: '2026-12-31', due: '2026-12-01', amount: 1 }), /раньше/);
  assert.throws(() => inv.prepare({}, { start: '2026-12-01', due: '2026-12-31', amount: 1 }), /Кому отправить/);
  assert.throws(() => inv.prepare(cfg, { start: '2026-12-01', due: '2026-12-31', amount: 1, to: 'не почта' }), /Неверный адрес/);
  // свои названия меток
  const p2 = inv.prepare({ ...cfg, tags: { sum: 'AMOUNT' }, subject: 'Счёт {{INVNO}} на {{AMOUNT}}' }, { start: '2026-12-01', due: '2026-12-02', amount: 5 });
  assert.strictEqual(p2.fields.AMOUNT, '5,00'); assert.strictEqual(p2.subject, 'Счёт INV-01122026 на 5,00');

  // вызов скрипта
  let sent;
  const okFetch = async (url, o) => { sent = { url, body: JSON.parse(o.body) }; return { status: 200, text: async () => JSON.stringify({ ok: true, pdfBase64: Buffer.from('%PDF').toString('base64'), pdfName: 'Invoice 48.pdf', pdfUrl: 'https://drive/x' }) }; };
  const g = await inv.generate({ url: 'https://script.google.com/macros/s/abc/exec', secret: 's3' }, p, { fetchImpl: okFetch });
  assert.strictEqual(g.pdf.toString(), '%PDF'); assert.strictEqual(g.pdfUrl, 'https://drive/x');
  assert.deepStrictEqual(sent.body, { secret: 's3', name: 'Invoice INV-01122026', fields: p.fields });
  await assert.rejects(inv.generate({ url: '', secret: 's' }, p, { fetchImpl: okFetch }), /адрес скрипта/);
  await assert.rejects(inv.generate({ url: 'https://script.google.com/x', secret: '' }, p, { fetchImpl: okFetch }), /пароль/);
  await assert.rejects(inv.generate({ url: 'https://script.google.com/x', secret: 's' }, p, { fetchImpl: async () => ({ status: 200, text: async () => '{"ok":false,"error":"Неверный пароль"}' }) }), /Неверный пароль/);
  await assert.rejects(inv.generate({ url: 'https://script.google.com/x', secret: 's' }, p, { fetchImpl: async () => ({ status: 200, text: async () => '<html>login</html>' }) }), /Веб-приложение/);

  // инструмент агента: подтверждение показывает готовое письмо; без модуля — подсказка
  const t = tools.tools ? tools.tools.find((x) => x.name === 'create_invoice') : tools.get('create_invoice');
  const ctx = { invoicePreview: (i) => inv.prepare(cfg, i), moduleOn: () => true, sendInvoice: async (i) => ({ no: '48', to: 'client@crmoz.com', subject: 'Invoice 48', pdfUrl: 'u' }) };
  const txt = t.confirmText({ start_date: '2026-12-01', due_date: '2026-12-31', amount: 500 }, ctx);
  assert.ok(txt.includes('Инвойс № INV-01122026') && txt.includes('client@crmoz.com') && txt.includes('500,00'), txt);
  assert.ok(/⚠/.test(t.confirmText({ start_date: '2026-12-01', due_date: '2026-11-01', amount: 5 }, ctx)));
  assert.ok(/отправлен/.test(await t.run({ start_date: '2026-12-01', due_date: '2026-12-31', amount: 500 }, ctx)));
  assert.ok(/Модуль Оплаты не подключён/.test(await t.run({ start_date: '2026-12-01', due_date: '2026-12-31', amount: 500 }, { ...ctx, moduleOn: () => false })));
  console.log('invoice: ок');
})().catch((e) => { console.error(e); process.exit(1); });
