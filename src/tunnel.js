// «Туннель»: файлы и команды других компьютеров домашней сети через системный SSH.
// Вход — по ключу, который создаёт сама программа; пароль от ноутбука вводится один раз в окне терминала и здесь не виден.
// Устройство находим по IP, а если роутер выдал новый — по MAC (он уникален и не меняется).
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const net = require('net');
const path = require('path');
const dgram = require('dgram');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { SftpClient, SftpError } = require('./sftp-client');

const WIN = process.platform === 'win32';
const CHECK_MS = 1500;
const HOST_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i;
const USER_RE = /^[\p{L}\p{N}_][\p{L}\p{N}._ -]{0,63}$/u;

class TunnelError extends Error { constructor(kind, text) { super(text); this.kind = kind; } }

// ---------- Устройства ----------
function normDevice(d = {}) {
  const host = String(d.host || '').trim(); const user = String(d.user || '').trim(); const port = Number(d.port) || 22;
  if (!HOST_RE.test(host) || (/^[\d.]+$/.test(host) && !net.isIPv4(host))) throw new TunnelError('input', 'Проверьте IP-адрес: он выглядит так — 192.168.1.25.');
  if (!USER_RE.test(user)) throw new TunnelError('input', 'Проверьте имя пользователя на ноутбуке. Его показывает команда whoami; для Windows нужна часть после «\\».');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TunnelError('input', 'Порт — число от 1 до 65535.');
  const osName = d.os === 'windows' ? 'windows' : 'linux';
  return {
    id: /^[a-f0-9]{8}$/.test(d.id || '') ? d.id : crypto.randomBytes(4).toString('hex'),
    name: String(d.name || '').replace(/\s+/g, ' ').trim().slice(0, 60) || (osName === 'windows' ? 'Ноутбук Windows' : 'Ноутбук Linux'),
    os: osName, host, user, port, mac: normMac(d.mac)
  };
}
const normMac = (m) => { const h = String(m || '').toLowerCase().replace(/[^0-9a-f]/g, ''); return h.length === 12 && !/^(0{12}|f{12})$/.test(h) ? h.match(/../g).join(':') : ''; };

// ---------- Сеть ----------
// Свой адрес: какой сетевой картой система пошла бы наружу. Пакетов не отправляет.
function ownIp(target = '192.0.2.1') {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4'); let done = false;
    const end = (ip) => { if (done) return; done = true; try { s.close(); } catch (_) {} resolve(ip && ip !== '0.0.0.0' ? ip : fallbackIp()); };
    s.on('error', () => end(''));
    try { s.connect(9, target, () => { try { end(s.address().address); } catch (_) { end(''); } }); } catch (_) { end(''); }
    setTimeout(() => end(''), 1000);
  });
}
const addresses = () => Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal);
const fallbackIp = () => { const l = addresses().map((a) => a.address); return l.find((a) => a.startsWith('192.168.')) || l[0] || ''; };

// 'online' — SSH отвечает; 'nossh' — компьютер в сети, но SSH выключен; 'offline' — не отвечает.
function probe(host, port, ms = CHECK_MS) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, family: 4 }); let done = false;
    const end = (st) => { if (done) return; done = true; s.destroy(); resolve(st); };
    s.setTimeout(ms, () => end('offline'));
    s.on('connect', () => end('online'));
    s.on('error', (e) => end(e.code === 'ECONNREFUSED' ? 'nossh' : 'offline'));
  });
}
const run = (cmd, args, timeout = 5000) => new Promise((resolve) => execFile(cmd, args, { timeout, windowsHide: true }, (_e, out) => resolve(String(out || ''))));
// Таблица соседей: IP -> MAC
async function neighbours() {
  const text = WIN ? await run('arp', ['-a']) : await run('ip', ['-4', 'neigh']); const map = new Map();
  for (const line of text.split('\n')) { const ip = line.match(/\b\d{1,3}(\.\d{1,3}){3}\b/); const mac = line.match(/\b[0-9a-f]{2}([:-][0-9a-f]{2}){5}\b/i); if (ip && mac && normMac(mac[0])) map.set(ip[0], normMac(mac[0])); }
  return map;
}
// Роутер сменил IP: обходим свою подсеть (только /24 вокруг своего адреса) и ищем знакомый MAC.
async function findByMac(mac, port) {
  const me = await ownIp(); if (!mac || !net.isIPv4(me)) return '';
  const base = me.split('.').slice(0, 3).join('.'); const all = Array.from({ length: 254 }, (_, i) => `${base}.${i + 1}`).filter((a) => a !== me);
  await Promise.all(Array.from({ length: 64 }, async () => { while (all.length) await probe(all.pop(), port, 500); }));
  for (const [ip, m] of await neighbours()) if (m === mac) return ip;
  return '';
}

// ---------- SSH ----------
const tool = (name) => { if (WIN) { const p = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', name + '.exe'); if (fs.existsSync(p)) return p; } return name; };
// Значения -o разбирает сам ssh: пробелы — в кавычки, % удваиваем, косые черты прямые.
const optPath = (p) => '"' + p.replace(/\\/g, '/').replace(/%/g, '%%') + '"';

function explain(stderr, d) {
  const t = String(stderr || '');
  if (/HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(t)) return new TunnelError('hostkey', `«${d.name}» ответил другим ключом. Так бывает после переустановки системы или если по этому адресу теперь другой компьютер. Если всё в порядке — нажмите «Привязать заново».`);
  if (/Permission denied|Too many authentication failures/i.test(t)) return new TunnelError('auth', `«${d.name}» ещё не привязан к этому компьютеру. Нажмите «Привязать».`);
  if (/Connection refused/i.test(t)) return new TunnelError('nossh', `«${d.name}» в сети, но SSH на нём не включён.`);
  if (/timed out|No route to host|unreachable|Host is down|Could not resolve/i.test(t)) return new TunnelError('offline', `«${d.name}» не отвечает: он выключен, спит или в другой сети.`);
  if (/ENOENT/.test(t)) return new TunnelError('nossh-client', 'На этом компьютере не найден клиент OpenSSH.');
  return new TunnelError('ssh', 'SSH: ' + (t.trim().split('\n').pop() || 'не удалось подключиться') + '.');
}

class Tunnel {
  // dir — папка для ключа; onDevice(d) — сохранить изменившееся устройство (новый IP, MAC)
  constructor({ dir, onDevice = () => {} }) {
    this.dir = dir; this.onDevice = onDevice; this.key = path.join(dir, 'id_ed25519'); this.known = path.join(dir, 'known_hosts');
    this.sessions = new Map(); this.jobs = new Map(); this.commands = new Map();
  }

  async ensureKey() {
    await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(this.key)) await new Promise((ok, no) => execFile(tool('ssh-keygen'), ['-q', '-t', 'ed25519', '-N', '', '-C', 'voice-assistant', '-f', this.key], { windowsHide: true }, (e) => (e ? no(explain(e.message, {})) : ok())));
    const [type, body] = (await fsp.readFile(this.key + '.pub', 'utf8')).trim().split(/\s+/);
    if (type !== 'ssh-ed25519' || !/^[A-Za-z0-9+/=]+$/.test(body)) throw new TunnelError('key', 'Ключ туннеля повреждён.');
    return `${type} ${body} voice-assistant`;
  }

  // HostKeyAlias: ключ ноутбука запоминается за устройством, а не за адресом — смена IP не мешает, а чужой компьютер на том же IP не пройдёт.
  args(d, extra = []) {
    return ['-F', 'none', '-p', String(d.port), '-l', d.user, '-o', 'HostKeyAlias=va-' + d.id, '-o', 'UserKnownHostsFile=' + optPath(this.known), '-o', 'GlobalKnownHostsFile=none',
      '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=7', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'LogLevel=ERROR', '-o', 'ForwardAgent=no', ...extra];
  }
  batch(d) { return this.args(d, ['-i', this.key, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes']); }

  async session(d) {
    const s = this.sessions.get(d.id);
    if (s && !s.closed) return s;
    await this.ensureKey();
    const c = new SftpClient(spawn(tool('ssh'), [...this.batch(d), '-s', d.host, 'sftp'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }));
    try { await c.init(); } catch (e) { throw explain(c.stderr || e.message, d); }
    this.sessions.set(d.id, c);
    this.remember(d).catch(() => {});
    return c;
  }
  async remember(d) { const mac = (await neighbours()).get(d.host); if (mac && mac !== d.mac) { d.mac = mac; this.onDevice(d); } }

  // Состояние для списка. Если по IP тишина, а MAC известен — ищем новый адрес (только по просьбе: search).
  async status(d, { search = false } = {}) {
    let st = await probe(d.host, d.port);
    if (st === 'offline' && search && d.mac) {
      const ip = await findByMac(d.mac, d.port);
      if (ip && ip !== d.host) { this.disconnect(d.id); d.host = ip; this.onDevice(d); st = await probe(ip, d.port); }
    }
    return { state: st, host: d.host, mac: d.mac };
  }

  disconnect(id) { const s = this.sessions.get(id); this.sessions.delete(id); if (s) s.close(); }
  closeAll() { for (const id of [...this.sessions.keys()]) this.disconnect(id); for (const j of this.jobs.values()) j.abort(); for (const c of this.commands.values()) c.kill(); }

  // ---------- Привязка: пароль вводится в окне терминала, ключ дописывается на ноутбуке ----------
  async pairScript(d) {
    const pub = await this.ensureKey();
    const remote = d.os === 'windows' ? winPair(pub) : `umask 077; mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && (grep -qF '${pub}' ~/.ssh/authorized_keys || (echo; echo '${pub}') >> ~/.ssh/authorized_keys) && echo OK`;
    await fsp.rm(this.marker(d), { force: true });
    return this.script('pair', d, ['-o', 'PubkeyAuthentication=no', '-o', 'NumberOfPasswordPrompts=3', d.host, remote], `Привязка: ${d.name} (${d.host})`, `Введите пароль пользователя ${d.user} на том компьютере. При вводе он не показывается.`);
  }
  // Готовность узнаём по отметке, которую оставляет скрипт. Пробовать войти каждые секунды нельзя: новые версии OpenSSH временно блокируют адрес за неудачные входы.
  marker(d) { return path.join(this.dir, `pair-${d.id}.ok`); }
  async paired(d) { if (!fs.existsSync(this.marker(d))) return false; await fsp.rm(this.marker(d), { force: true }); return true; }
  async forgetHost(d) {
    this.disconnect(d.id);
    try { const t = await fsp.readFile(this.known, 'utf8'); await fsp.writeFile(this.known, t.split('\n').filter((l) => !l.startsWith('va-' + d.id + ' ') && !l.startsWith(`[va-${d.id}]`)).join('\n')); } catch (_) {}
  }
  // Окно терминала по SSH; cwd — папка на ноутбуке, куда сразу перейти (та, что открыта в файлах «Туннеля»)
  async terminalScript(d, cwd = '') {
    await this.ensureKey();
    const go = remoteCd(d, cwd);
    return this.script('term', d, ['-i', this.key, '-o', 'IdentitiesOnly=yes', '-t', d.host, ...(go ? [go] : [])], `${d.name} (${d.host})`,
      (go ? `Папка: ${d.os === 'windows' ? toWin(cwd) : cwd}. ` : '') + 'Команды выполняются на том компьютере. Выход: exit');
  }

  async script(kind, d, extra, title, hint) {
    const a = [tool('ssh'), ...this.args(d, extra)]; const file = path.join(this.dir, `${kind}-${d.id}.${WIN ? 'cmd' : 'sh'}`);
    if (WIN) {
      const q = (s) => '"' + String(s).replace(/%/g, '%%').replace(/"/g, '\\"') + '"'; const say = (s) => s.replace(/[%&|<>^"()!]/g, ' ');
      await fsp.writeFile(file, ['@echo off', 'chcp 65001 >nul', 'title ' + say(title), 'echo ' + say(title), 'echo ' + say(hint), 'echo.', a.map(q).join(' '), `if errorlevel 1 (echo. & echo Не получилось. Текст ошибки выше.) else (echo Готово.${kind === 'pair' ? ' & type nul > ' + q(this.marker(d)) : ''})`, 'pause', ''].join('\r\n'));
    } else {
      const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
      await fsp.writeFile(file, ['#!/bin/sh', `echo ${q(title)}`, `echo ${q(hint)}`, 'echo', `if ${a.map(q).join(' ')}; then echo 'Готово.'${kind === 'pair' ? `; : > ${q(this.marker(d))}` : ''}; else echo; echo 'Не получилось. Текст ошибки выше.'; fi`, "printf 'Нажмите Enter, чтобы закрыть окно '", 'read _', ''].join('\n'), { mode: 0o700 });
    }
    return file;
  }

  // ---------- Файлы ----------
  async listRemote(d, dir) {
    const s = await this.session(d);
    return this.guard(d, async () => {
      const p = await s.realpath(dir || '.'); const items = await s.list(p);
      await Promise.all(items.filter((i) => i.link).map(async (i) => { try { i.dir = (await s.stat(join(p, i.name))).dir; } catch (_) { i.broken = true; } }));
      return { path: p, parent: parentOf(p), items: sortItems(items) };
    });
  }
  async guard(d, fn) {
    try { return await fn(); } catch (e) {
      if (e instanceof SftpError || e instanceof TunnelError) throw e;
      const s = this.sessions.get(d.id); if (s && s.closed) { this.sessions.delete(d.id); throw explain(s.stderr || 'timed out', d); }
      throw e;
    }
  }
  async mkdirRemote(d, dir, name) { const s = await this.session(d); return this.guard(d, () => s.mkdir(join(dir, checkName(name)))); }
  async renameRemote(d, dir, from, to) {
    const s = await this.session(d);
    return this.guard(d, async () => { const b = join(dir, checkName(to)); if (from.toLowerCase() !== to.toLowerCase() && await s.exists(b)) throw new TunnelError('exists', `«${to}» уже есть в этой папке.`); await s.rename(join(dir, checkName(from)), b); });
  }
  async removeRemote(d, dir, names) {
    const s = await this.session(d);
    const del = async (p) => { const a = await s.lstat(p); if (a.dir && !a.link) { for (const i of await s.list(p)) await del(join(p, checkName(i.name))); await s.rmdir(p); } else await s.remove(p); };
    return this.guard(d, async () => { for (const n of names) await del(join(dir, checkName(n))); });
  }

  // Копирование. direction: 'up' — отсюда на ноутбук, 'down' — оттуда сюда.
  // Без overwrite при совпадении имён ничего не трогает и возвращает { conflicts }.
  async copy(d, { job, direction, from, to, names, overwrite = false }, onProgress = () => {}) {
    const s = await this.session(d); const ac = new AbortController(); this.jobs.set(job, ac);
    const up = direction === 'up'; const L = localFs(), R = remoteFs(s); const src = up ? L : R, dst = up ? R : L;
    try {
      return await this.guard(d, async () => {
        const conflicts = [];
        for (const n of names) if (await dst.lstat(dst.join(to, checkName(n)))) conflicts.push(n);
        if (conflicts.length && !overwrite) return { conflicts };
        const plan = []; let total = 0; let skipped = 0;
        const walk = async (a, b) => {
          if (ac.signal.aborted) throw new TunnelError('cancel', 'Копирование отменено.');
          let st = await src.lstat(a); if (!st) return;
          if (st.link) { st = await src.stat(a); if (!st || st.dir) { skipped++; return; } } // ссылки на папки не обходим — можно зациклиться
          if (st.dir) { plan.push({ dir: true, b }); for (const n of await src.names(a)) await walk(src.join(a, checkName(n)), dst.join(b, checkName(n))); }
          else if (st.file) { plan.push({ a, b, size: st.size }); total += st.size; } else skipped++;
        };
        for (const n of names) await walk(src.join(from, n), dst.join(to, n));
        let done = 0; let files = 0; let last = 0;
        const tick = (name, force) => { const now = Date.now(); if (force || now - last > 120) { last = now; onProgress({ job, done, total, files, count: plan.filter((x) => !x.dir).length, name }); } };
        for (const x of plan) {
          const was = await dst.lstat(x.b);
          if (x.dir) { if (was && !was.dir) throw new TunnelError('exists', `«${dst.base(x.b)}» — файл, а копируется папка с таким же именем.`); if (!was) await dst.mkdir(x.b); continue; }
          if (was && was.dir) throw new TunnelError('exists', `«${dst.base(x.b)}» — папка, а копируется файл с таким же именем.`);
          const part = x.b + '.va-part'; const name = src.base(x.a); // недокачанный файл не заменяет готовый
          const o = { signal: ac.signal, onBytes: (n) => { done += n; tick(name); } }; tick(name, true);
          try {
            if (up) { const fh = await fsp.open(x.a, 'r'); try { await s.upload(fh, part, o); } finally { await fh.close(); } }
            else { const fh = await fsp.open(part, 'w'); try { await s.download(x.a, fh, o); } finally { await fh.close(); } }
            if (was) await dst.remove(x.b);
            await dst.rename(part, x.b);
          } catch (e) { await dst.remove(part).catch(() => {}); throw ac.signal.aborted ? new TunnelError('cancel', 'Копирование отменено.') : e; }
          files++; tick(name, true);
        }
        return { ok: true, files, skipped };
      });
    } finally { this.jobs.delete(job); }
  }
  cancel(job) { const j = this.jobs.get(job); if (j) j.abort(); }

  // ---------- Команда на ноутбуке ----------
  async exec(d, { job, cwd, command }, onData = () => {}) {
    await this.ensureKey();
    const text = String(command || '').replace(/\r\n/g, '\n').trim(); if (!text) return { code: 0 };
    let line;
    if (d.os === 'windows') line = (cwd && /^\/[a-z]:/i.test(cwd) ? `chcp 65001>nul & cd /d "${toWin(cwd)}" & ` : 'chcp 65001>nul & ') + text.split('\n').filter((l) => l.trim()).join(' & ');
    else line = 'export TERM=dumb PAGER=cat GIT_PAGER=cat SYSTEMD_PAGER=cat\n' + (cwd ? `cd '${cwd.replace(/'/g, "'\\''")}' || exit 1\n` : '') + text;
    return new Promise((resolve, reject) => {
      // Linux: псевдотерминал (-tt) — тогда «Стоп» завершает и саму команду на ноутбуке (например, uvicorn), а не только связь
      const c = spawn(tool('ssh'), [...this.batch(d), d.os === 'windows' ? '-T' : '-tt', d.host, line], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); this.commands.set(job, c); let err = '';
      const pipe = (st, isErr) => { const dec = new TextDecoder(); st.on('data', (b) => { const t = dec.decode(b, { stream: true }).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r(?=\n)/g, ''); if (isErr) err = (err + t).slice(-2000); if (t) onData({ job, text: t, err: isErr }); }); };
      pipe(c.stdout, false); pipe(c.stderr, true);
      c.on('error', (e) => { this.commands.delete(job); reject(explain(e.message, d)); });
      c.on('close', (code) => { this.commands.delete(job); if (code === 255 && /Permission denied|verification failed|IDENTIFICATION|timed out|refused|No route|unreachable/i.test(err)) return reject(explain(err, d)); resolve({ code, stopped: !!c.stopped }); });
    });
  }
  stopExec(job) { const c = this.commands.get(job); if (c) { c.stopped = true; c.kill(); } }
}

// Ключ для Windows: у администраторов OpenSSH читает отдельный файл с закрытыми правами, поэтому пишем в оба.
function winPair(pub) {
  const ps = `$ErrorActionPreference='Stop';$k='${pub}'
function Add-Key($f){New-Item -ItemType Directory -Force (Split-Path $f)|Out-Null;if(!(Test-Path $f) -or !(Select-String -Path $f -SimpleMatch $k -Quiet)){Add-Content -Path $f -Value @('',$k) -Encoding ascii}}
Add-Key "$env:USERPROFILE\\.ssh\\authorized_keys"
if(([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){$f="$env:ProgramData\\ssh\\administrators_authorized_keys";Add-Key $f;icacls.exe $f /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F'|Out-Null}
'OK'`;
  return 'powershell -NoProfile -EncodedCommand ' + Buffer.from(ps, 'utf16le').toString('base64');
}

// ---------- Пути ----------
const join = (dir, name) => (dir.endsWith('/') ? dir : dir + '/') + name;                    // на ноутбуке: /home/x или /C:/Users/x
const parentOf = (p) => { const t = p.replace(/\/+$/, ''); const i = t.lastIndexOf('/'); return !t ? '' : i <= 0 ? '/' : t.slice(0, i); };
const toWin = (p) => p.replace(/^\//, '').replace(/\//g, '\\').replace(/^([a-z]:)$/i, '$1\\').replace(/"/g, '');
// Имя приходит и с чужого компьютера: «..» или «a/b» увели бы запись в другую папку.
function checkName(n) {
  const s = String(n);
  if (!s || s === '.' || s === '..' || /[/\0]/.test(s) || (WIN && /[\\]/.test(s))) throw new TunnelError('name', `Недопустимое имя: «${s}».`);
  return s;
}
const sortItems = (l) => l.sort((a, b) => (b.dir ? 1 : 0) - (a.dir ? 1 : 0) || a.name.localeCompare(b.name, 'ru', { numeric: true, sensitivity: 'base' }));

const info = (st) => ({ size: st.size, mtime: st.mtimeMs, dir: st.isDirectory(), file: st.isFile(), link: st.isSymbolicLink() });
const orNull = (p) => p.catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
const WIN_BAD = /[<>:"|?*\x00-\x1f]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
function localFs() {
  return {
    join: (d, n) => { if (WIN && WIN_BAD.test(n)) throw new TunnelError('name', `В Windows нельзя создать файл с именем «${n}».`); return path.join(d, n); }, base: (p) => path.basename(p),
    lstat: (p) => orNull(fsp.lstat(p).then(info)), stat: (p) => orNull(fsp.stat(p).then(info)), names: (p) => fsp.readdir(p),
    mkdir: (p) => fsp.mkdir(p), remove: (p) => fsp.unlink(p), rename: (a, b) => fsp.rename(a, b)
  };
}
function remoteFs(s) {
  return { join, base: (p) => p.split('/').pop(), lstat: (p) => s.exists(p), stat: async (p) => { try { return await s.stat(p); } catch (e) { if (e.code === 2) return null; throw e; } }, names: async (p) => (await s.list(p)).map((i) => i.name), mkdir: (p) => s.mkdir(p), remove: (p) => s.remove(p), rename: (a, b) => s.rename(a, b) };
}

// ---------- Файлы этого компьютера ----------
async function listLocal(dir) {
  if (WIN && dir === '/') { // «выше диска» — список дисков
    const items = []; await Promise.all([...'CDEFGHIJKLMNOPQRSTUVWXYZAB'].map(async (c) => { try { await fsp.access(c + ':\\'); items.push({ name: c + ':\\', dir: true, size: 0, mtime: 0, drive: true }); } catch (_) {} }));
    return { path: '/', parent: '', items: sortItems(items) };
  }
  const p = path.resolve(dir || os.homedir()); const items = [];
  for (const e of await fsp.readdir(p, { withFileTypes: true })) {
    const i = { name: e.name, dir: e.isDirectory(), link: e.isSymbolicLink(), size: 0, mtime: 0 };
    try { const st = await fsp.stat(path.join(p, e.name)); i.dir = st.isDirectory(); i.size = st.size; i.mtime = st.mtimeMs; } catch (_) { i.broken = true; }
    items.push(i);
  }
  const up = path.dirname(p); return { path: p, parent: up !== p ? up : WIN ? '/' : '', items: sortItems(items) };
}
const localPath = (dir, name) => (WIN && dir === '/' ? name : path.join(dir, checkName(name)));

// Команда для ssh: перейти в папку и остаться в обычной оболочке. '' — без перехода (домашняя папка)
function remoteCd(d, cwd) {
  const p = String(cwd || '').trim();
  if (!p || p === '.' || p === '~' || /[\r\n\0]/.test(p)) return '';
  if (d.os === 'windows') {
    if (!/^\/[a-z]:/i.test(p) || p.includes('"')) return '';
    const w = toWin(p); // «C:\» перед кавычкой сломал бы разбор аргументов — «C:\.» то же самое
    return `cmd /k cd /d "${w.endsWith('\\') ? w + '.' : w}"`;
  }
  return `cd '${p.replace(/'/g, "'\\''")}' 2>/dev/null || echo 'Папки уже нет — открыта домашняя.'; exec "\${SHELL:-/bin/bash}" -l`;
}

module.exports = { remoteCd, Tunnel, TunnelError, normDevice, normMac, ownIp, probe, neighbours, listLocal, localPath, checkName, explain, winPair, toWin };
