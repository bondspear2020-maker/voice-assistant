// Zoho Cliq: прослушивание через MCP (подменный MCP-сервер): проверка инструментов, список чатов, новые сообщения.
const assert = require('assert'); const http = require('http');
const { CliqWatcher, parseChats, parseMessages, argsFor } = require(process.argv[2] + '/src/cliq.js');

let msgs = [{ id: 'm1', time: 1000, sender: { name: 'Дмитрий' }, content: { text: 'старое' } }];
let tools = [
  { name: 'list_chats', inputSchema: { properties: { limit: { type: 'integer' } } } },
  { name: 'list_messages', inputSchema: { properties: { CHAT_ID: { type: 'string' }, limit: { type: 'integer' } } } },
  { name: 'send_message_to_chat', inputSchema: { properties: {} } }
];
const calls = [];
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
    const j = JSON.parse(b);
    res.setHeader('content-type', 'application/json');
    if (j.method === 'initialize') { res.setHeader('mcp-session-id', 's1'); return res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { protocolVersion: '2025-06-18' } })); }
    if (!j.id) return res.end('');
    if (j.method === 'tools/list') return res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { tools } }));
    calls.push(j.params);
    const data = j.params.name === 'list_chats'
      ? { data: [{ chat_id: 'CT_1', name: 'Разработка', chat_type: 'channel', last_modified_time: '1765000000000' }, { chat_id: 'CT_2', title: 'Таня', chat_type: 'dm' }] }
      : { data: (global.__msgsBy && global.__msgsBy[JSON.stringify(j.params.arguments).match(/CT_\d/)[0]]) || msgs };
    res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } }));
  });
});
srv.listen(0, '127.0.0.1', async () => {
  try {
    const url = `http://127.0.0.1:${srv.address().port}/mcp`;
    const batches = []; let saved = null;
    const msgsBy = {}; // сообщения по чатам
    msgsBy.CT_1 = msgs; msgsBy.CT_2 = [{ id: 'd1', time: 1000, sender: { name: 'Таня', id: '777' }, content: { text: 'старое' } }];
    const w = new CliqWatcher({ conn: async () => ({ url }), getWatched: () => [{ id: 'CT_1', name: 'Разработка' }, { id: 'CT_2', name: 'Таня' }], getMyName: () => 'Дмитрий',
      onBatch: (b) => batches.push(b), saveState: (s) => { saved = JSON.parse(JSON.stringify(s)); } });
    global.__msgsBy = msgsBy;
    const chk = await w.check();
    assert.deepStrictEqual(chk.missing, []); assert.deepStrictEqual(chk.used, ['list_chats', 'list_messages']); assert.deepStrictEqual(chk.write, ['send_message_to_chat']);
    const { findTools } = require(process.argv[2] + '/src/cliq.js');
    const ft = findTools([{ name: 'ZohoCliq_list_chats' }, { name: 'ZohoCliq_list_messages' }, { name: 'ZohoCliq_delete_messages' }]);
    assert.strictEqual(ft.chats.name, 'ZohoCliq_list_chats'); assert.strictEqual(ft.messages.name, 'ZohoCliq_list_messages');
    assert.deepStrictEqual((await w.chats()).map((c) => [c.id, c.name, c.direct]), [['CT_1', 'Разработка', false], ['CT_2', 'Таня', true]]);
    await w.poll(); // первый раз — только запоминаем, старое не читаем
    assert.strictEqual(batches.length, 0); assert.strictEqual(saved.lastSeen.CT_1, 1000 * 1000);
    assert.deepStrictEqual(calls[calls.length - 1].arguments, { CHAT_ID: 'CT_2', limit: 20 });
    // группа: без упоминания — молчим, «@Dmitriy» — читаем, своё (Dmitriy Bondar = Дмитрий) — никогда
    msgsBy.CT_1.push({ id: 'm2', time: 2000, sender: { name: 'Олег', id: '888' }, content: { text: 'Созвон в 15:00' } },
      { id: 'm3', time: 2100, sender: { name: 'Олег', id: '888' }, content: { text: '@Dmitriy глянь задачу' } },
      { id: 'm4', time: 2500, sender: { name: 'Dmitriy Bondar', id: '555' }, content: { text: '@Олег ок' } });
    // личный: всё от собеседника, своё — нет (и так узнаём мой id)
    msgsBy.CT_2.push({ id: 'd2', time: 2000, sender: { name: 'Таня', id: '777' }, content: { text: 'Ты скоро?' } },
      { id: 'd3', time: 2200, sender: { name: 'Dmitriy Bondar', id: '555' }, content: { text: 'Да, иду' } });
    await w.poll();
    assert.deepStrictEqual(batches.map((b) => [b.name, b.direct, b.messages.map((m) => m.text)]), [['Разработка', false, ['@Dmitriy глянь задачу']], ['Таня', true, ['Ты скоро?']]]);
    assert.deepStrictEqual(saved.meIds, ['555']);
    await w.poll(); assert.strictEqual(batches.length, 2); // повторно не сообщаем
    // только чтение: инструменты отправки не вызываются
    assert.ok(calls.every((c) => /^list_/.test(c.name)));
    // не хватает инструментов — говорим, каких
    tools = tools.filter((t) => t.name !== 'list_messages');
    assert.match((await w.check()).missing.join(), /list_messages/);
    // вложенные параметры Zoho MCP: path_variables.CHAT_ID, query_params.limit — без лишнего chat_id наверху
    const nested = { inputSchema: { properties: { path_variables: { type: 'object', properties: { CHAT_ID: { type: 'string' } } }, query_params: { type: 'object', properties: { limit: { type: 'string' } } } } } };
    assert.deepStrictEqual(argsFor(nested, { chatId: 'CT_1', limit: 20 }), { path_variables: { CHAT_ID: 'CT_1' }, query_params: { limit: '20' } });
    assert.deepStrictEqual(argsFor({ inputSchema: { properties: { chatid: { type: 'string' } } } }, { chatId: 'X' }), { chatid: 'X' });
    const { schemaHint } = require(process.argv[2] + '/src/cliq.js');
    assert.strictEqual(schemaHint(nested), 'path_variables.CHAT_ID, query_params.limit');
    { // отправка: «Post message in chat» с номером чата и текстом во вложенных параметрах
      const tool = { inputSchema: { properties: { path_variables: { type: 'object', properties: { CHAT_ID: { type: 'string' } } }, body: { type: 'object', properties: { text: { type: 'string' } } } } } };
      assert.deepStrictEqual(argsFor(tool, { chatId: 'CT_1', text: 'привет' }), { path_variables: { CHAT_ID: 'CT_1' }, body: { text: 'привет' } });
    }
    console.log('cliq: ok');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { srv.close(); }
});
