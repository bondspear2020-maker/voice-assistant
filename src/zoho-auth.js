// Вход в Zoho MCP по стандарту MCP OAuth: поиск адресов входа, авто-регистрация клиента (DCR),
// вход в браузере (PKCE, обратный адрес на этом компьютере), обновление токена и проверка соединения.
const http = require('http');
const crypto = require('crypto');

const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const cut = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };

// Ссылка Zoho содержит ключ доступа: убираем её и длинные части пути из любых сообщений.
function redact(text, url) {
  let s = String(text == null ? '' : text);
  try {
    s = s.split(String(url)).join('[ссылка]');
    for (const seg of new URL(String(url)).pathname.split('/').filter((x) => x.length >= 12)) s = s.split(seg).join('…');
  } catch (_) {}
  return s;
}

async function request(url, init = {}) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: r.status, ok: r.ok, headers: r.headers, text, json };
}

// Ответ MCP-сервера бывает обычным JSON или потоком событий (SSE).
function parseMcp(res, id) {
  const ct = String(res.headers.get('content-type') || '');
  if (ct.includes('event-stream')) {
    let found = null;
    for (const line of res.text.split('\n')) {
      if (!line.startsWith('data:')) continue;
      try {
        const m = JSON.parse(line.slice(5).trim());
        if (m && m.id === id) return m;
        if (!found && (m.result || m.error)) found = m;
      } catch (_) {}
    }
    return found;
  }
  return res.json;
}

const post = (url, headers, body) => request(url, { method: 'POST', headers, body: JSON.stringify(body) });

// Открывает сессию MCP: initialize + список инструментов. Нужен и для проверки, и для вызова инструментов.
async function openSession(url, token) {
  const h = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  if (token) h.authorization = 'Bearer ' + token;
  const init = await post(url, h, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'voice-assistant', version: '1' } } });
  if (init.status === 401 || init.status === 403) return { needAuth: true, www: init.headers.get('www-authenticate') || '' };
  if (!init.ok) return { ok: false, text: `Сервер ответил ${init.status}: ${cut(init.text, 150)}` };
  const msg = parseMcp(init, 1);
  if (!msg || msg.error) return { ok: false, text: 'Сервер не принял запрос initialize: ' + cut((msg && msg.error && msg.error.message) || 'пустой ответ', 150) };
  const h2 = { ...h, 'mcp-protocol-version': (msg.result && msg.result.protocolVersion) || '2025-06-18' };
  const sid = init.headers.get('mcp-session-id');
  if (sid) h2['mcp-session-id'] = sid;
  await post(url, h2, { jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => {});
  const tl = await post(url, h2, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  if (tl.status === 401 || tl.status === 403) return { needAuth: true, www: tl.headers.get('www-authenticate') || '' };
  if (!tl.ok) return { ok: false, text: `Список инструментов: сервер ответил ${tl.status}: ${cut(tl.text, 150)}` };
  const m2 = parseMcp(tl, 2);
  if (!m2 || m2.error) return { ok: false, text: 'Не удалось получить инструменты: ' + cut((m2 && m2.error && m2.error.message) || 'пустой ответ', 150) };
  return { ok: true, headers: h2, tools: (m2.result && m2.result.tools) || [] };
}

// Пробное соединение с MCP-сервером напрямую.
async function probe(url, token) {
  const s = await openSession(url, token);
  if (!s.ok) return s;
  return { ok: true, tools: s.tools.map((t) => t.name) };
}

// Вызов одного инструмента. pick(tools) выбирает инструмент, args(tool) собирает аргументы по его схеме.
async function callTool(url, token, pick, args) {
  const s = await openSession(url, token);
  if (!s.ok) return s;
  const tool = pick(s.tools);
  if (!tool) return { ok: false, missing: true, tools: s.tools.map((t) => t.name), text: 'На MCP-сервере нет подходящего инструмента.' };
  const r = await post(url, s.headers, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: tool.name, arguments: args ? args(tool) : {} } });
  if (r.status === 401 || r.status === 403) return { needAuth: true, www: r.headers.get('www-authenticate') || '' };
  if (!r.ok) return { ok: false, tool: tool.name, text: `Инструмент ${tool.name}: сервер ответил ${r.status}: ${cut(r.text, 200)}` };
  const m = parseMcp(r, 3);
  if (!m) return { ok: false, tool: tool.name, text: 'Пустой ответ инструмента.' };
  if (m.error) return { ok: false, tool: tool.name, text: `Инструмент ${tool.name}: ${cut(m.error.message || JSON.stringify(m.error), 200)}` };
  const text = ((m.result && m.result.content) || []).map((c) => c.text || '').join('\n');
  if (m.result && m.result.isError) return { ok: false, tool: tool.name, text: `Инструмент ${tool.name} вернул ошибку: ${cut(text, 200)}` };
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { ok: true, tool: tool.name, text, json };
}

// Где у сервера вход: описание ресурса → сервер авторизации → его адреса.
async function discover(mcpUrl, www) {
  const u = new URL(mcpUrl);
  const cands = [];
  const m = /resource_metadata="([^"]+)"/.exec(www || '');
  if (m) cands.push(m[1]);
  cands.push(`${u.origin}/.well-known/oauth-protected-resource${u.pathname}`, `${u.origin}/.well-known/oauth-protected-resource`);
  let prm = null;
  for (const c of cands) {
    try { const r = await request(c); if (r.ok && r.json) { prm = r.json; break; } } catch (_) {}
  }
  const issuer = (prm && prm.authorization_servers && prm.authorization_servers[0]) || u.origin;
  const iu = new URL(issuer);
  const p = iu.pathname.replace(/\/$/, '');
  const urls = [
    `${iu.origin}/.well-known/oauth-authorization-server${p}`,
    `${iu.origin}/.well-known/openid-configuration${p}`,
    `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`,
    `${iu.origin}/.well-known/oauth-authorization-server`
  ];
  let as = null;
  for (const c of urls) {
    try { const r = await request(c); if (r.ok && r.json && r.json.authorization_endpoint && r.json.token_endpoint) { as = r.json; break; } } catch (_) {}
  }
  if (!as) throw new Error('Не удалось найти адреса входа (OAuth) у сервера Zoho.');
  const wScope = /scope="([^"]+)"/.exec(www || '');
  return {
    as,
    resource: (prm && prm.resource) || mcpUrl,
    scope: (wScope && wScope[1]) || (prm && Array.isArray(prm.scopes_supported) && prm.scopes_supported.join(' ')) || ''
  };
}

async function register(as, redirectUri) {
  if (!as.registration_endpoint) throw new Error('Сервер не поддерживает автоматическую регистрацию приложения (DCR). Нужен ручной OAuth-клиент.');
  const r = await request(as.registration_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'Голосовой помощник', redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none'
    })
  });
  if (!r.json || !r.json.client_id) throw new Error(`Регистрация приложения в Zoho не удалась (${r.status}): ${cut((r.json && (r.json.error_description || r.json.error)) || r.text, 150)}`);
  return r.json;
}

async function tokenRequest(endpoint, params) {
  const r = await request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(params).toString()
  });
  if (!r.json || !r.json.access_token) throw new Error(`Zoho не выдал токен (${r.status}): ${cut((r.json && (r.json.error_description || r.json.error)) || r.text, 150)}`);
  return r.json;
}

function lifetimeMs(t) {
  // Zoho может отдавать срок в секундах или в миллисекундах.
  let s = Number(t.expires_in_sec) || Number(t.expires_in) || 3600;
  if (s > 100000) s = s / 1000;
  return s * 1000;
}

// Вход в браузере. openUrl открывает адрес в браузере пользователя.
async function login(mcpUrl, www, { openUrl, timeoutMs = 180000 }) {
  const { as, resource, scope } = await discover(mcpUrl, www);
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const redirect = `http://127.0.0.1:${server.address().port}/callback`;
  let timer;
  try {
    const reg = await register(as, redirect);
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    const codeP = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Время ожидания входа вышло (3 минуты). Нажмите проверку ещё раз.')), timeoutMs);
      server.on('request', (req, res) => {
        const q = new URL(req.url, redirect);
        if (q.pathname !== '/callback') { res.statusCode = 404; res.end(); return; }
        res.setHeader('content-type', 'text/html; charset=utf-8');
        const err = q.searchParams.get('error');
        if (err) { res.end('<h3>Вход отменён.</h3>Вернитесь в «Голосовой помощник».'); reject(new Error('Zoho отклонил вход: ' + (q.searchParams.get('error_description') || err))); return; }
        if (q.searchParams.get('state') !== state || !q.searchParams.get('code')) { res.statusCode = 400; res.end('Неверный ответ.'); return; }
        res.end('<h3>Готово!</h3>Можно закрыть эту вкладку и вернуться в «Голосовой помощник».');
        resolve(q.searchParams.get('code'));
      });
    });
    const au = new URL(as.authorization_endpoint);
    const sp = au.searchParams;
    sp.set('response_type', 'code'); sp.set('client_id', reg.client_id); sp.set('redirect_uri', redirect);
    sp.set('code_challenge', challenge); sp.set('code_challenge_method', 'S256'); sp.set('state', state); sp.set('resource', resource);
    if (scope) sp.set('scope', scope);
    openUrl(au.toString());
    const code = await codeP;
    const params = { grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: reg.client_id, code_verifier: verifier, resource };
    if (reg.client_secret) params.client_secret = reg.client_secret;
    const t = await tokenRequest(as.token_endpoint, params);
    return {
      client_id: reg.client_id, client_secret: reg.client_secret || '', token_endpoint: as.token_endpoint, resource,
      access_token: t.access_token, refresh_token: t.refresh_token || '', expires_at: Date.now() + lifetimeMs(t)
    };
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

async function refresh(auth) {
  if (!auth.refresh_token) throw new Error('Нужно войти заново.');
  const params = { grant_type: 'refresh_token', refresh_token: auth.refresh_token, client_id: auth.client_id, resource: auth.resource };
  if (auth.client_secret) params.client_secret = auth.client_secret;
  const t = await tokenRequest(auth.token_endpoint, params);
  return { ...auth, access_token: t.access_token, refresh_token: t.refresh_token || auth.refresh_token, expires_at: Date.now() + lifetimeMs(t) };
}

// Токен, годный для запроса: при необходимости обновляется. Возвращает { token, auth }, auth меняется только при обновлении.
async function freshToken(auth) {
  if (auth.expires_at - 60000 > Date.now()) return { token: auth.access_token, auth };
  const n = await refresh(auth);
  return { token: n.access_token, auth: n };
}

// Вызов инструмента в уже открытой сессии (несколько вызовов подряд — без повторного initialize).
async function callInSession(url, sess, name, args, id = 3) {
  const r = await post(url, sess.headers, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args || {} } });
  if (r.status === 401 || r.status === 403) return { needAuth: true };
  if (!r.ok) return { ok: false, text: `Инструмент ${name}: сервер ответил ${r.status}: ${cut(r.text, 200)}` };
  const m = parseMcp(r, id);
  if (!m) return { ok: false, text: 'Пустой ответ инструмента.' };
  if (m.error) return { ok: false, text: `Инструмент ${name}: ${cut(m.error.message || JSON.stringify(m.error), 200)}` };
  const text = ((m.result && m.result.content) || []).map((c) => c.text || '').join('\n');
  if (m.result && m.result.isError) return { ok: false, text: `Инструмент ${name} вернул ошибку: ${cut(text, 200)}` };
  let json = (m.result && m.result.structuredContent) || null;
  if (!json) { try { json = JSON.parse(text); } catch (_) {} }
  return { ok: true, text, json };
}

module.exports = { request, probe, callTool, login, refresh, freshToken, redact, discover, openSession, callInSession };
