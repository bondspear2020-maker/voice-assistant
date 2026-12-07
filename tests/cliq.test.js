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
      : { data: msgs };
    res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } }));
  });
});
srv.listen(0, '127.0.0.1', async () => {
  try {
    const url = `http://127.0.0.1:${srv.address().port}/mcp`;
    const batches = []; let saved = null;
    const w = new CliqWatcher({ conn: async () => ({ url }), getWatched: () => [{ id: 'CT_1', name: 'Разработка' }], getMyName: () => 'Я Сам',
      onBatch: (b) => batches.push(b), saveState: (s) => { saved = JSON.parse(JSON.stringify(s)); } });
    const chk = await w.check();
    assert.deepStrictEqual(chk.missing, []); assert.deepStrictEqual(chk.used, ['list_chats', 'list_messages']); assert.deepStrictEqual(chk.write, ['send_message_to_chat']);
    const { findTools } = require(process.argv[2] + '/src/cliq.js');
    const ft = findTools([{ name: 'ZohoCliq_list_chats' }, { name: 'ZohoCliq_list_messages' }, { name: 'ZohoCliq_delete_messages' }]);
    assert.strictEqual(ft.chats.name, 'ZohoCliq_list_chats'); assert.strictEqual(ft.messages.name, 'ZohoCliq_list_messages');
    assert.deepStrictEqual((await w.chats()).map((c) => [c.id, c.name]), [['CT_1', 'Разработка'], ['CT_2', 'Таня']]);
    await w.poll(); // первый раз — только запоминаем, старое не читаем
    assert.strictEqual(batches.length, 0); assert.strictEqual(saved.lastSeen.CT_1, 1000 * 1000);
    assert.deepStrictEqual(calls[calls.length - 1].arguments, { CHAT_ID: 'CT_1', limit: 20 });
    msgs = msgs.concat([{ id: 'm2', time: 2000, sender: { name: 'Дмитрий' }, content: { text: 'Созвон в 15:00' } }, { id: 'm3', time: 2500, sender: { name: 'Я Сам' }, content: { text: 'ок' } }]);
    await w.poll();
    assert.strictEqual(batches.length, 1);
    assert.deepStrictEqual(batches[0].messages.map((m) => [m.who, m.text]), [['Дмитрий', 'Созвон в 15:00']]); // своё не читаем
    await w.poll(); assert.strictEqual(batches.length, 1); // повторно не сообщаем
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
    console.log('cliq: ok');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { srv.close(); }
});
