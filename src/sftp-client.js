// Клиент SFTP версии 3 поверх «ssh -s <адрес> sftp»: файлы другого компьютера без сторонних библиотек.
// Работает с системным OpenSSH (Windows 10+ и Linux). Протокол двоичный, имена файлов — UTF-8.
const T = { INIT: 1, VERSION: 2, OPEN: 3, CLOSE: 4, READ: 5, WRITE: 6, LSTAT: 7, OPENDIR: 11, READDIR: 12, REMOVE: 13, MKDIR: 14, RMDIR: 15, REALPATH: 16, STAT: 17, RENAME: 18, STATUS: 101, HANDLE: 102, DATA: 103, NAME: 104, ATTRS: 105 };
const STATUS_TEXT = { 2: 'нет такого файла или папки', 3: 'нет прав доступа', 4: 'не получилось (возможно, такое имя уже есть, папка не пуста или файл занят)', 7: 'соединение потеряно', 8: 'не поддерживается' };
const OPEN = { READ: 1, WRITE: 2, CREAT: 8, TRUNC: 16, EXCL: 32 };
const CHUNK = 32 * 1024;   // столько гарантированно принимает любой сервер
const WINDOW = 32;         // запросов одновременно: без этого по Wi-Fi медленно
const MAX_PACKET = 1024 * 1024;

class SftpError extends Error { constructor(code, text) { super(text || STATUS_TEXT[code] || 'ошибка ' + code); this.code = code; } }

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const str = (s) => { const b = Buffer.isBuffer(s) ? s : Buffer.from(String(s), 'utf8'); return Buffer.concat([u32(b.length), b]); };
const NO_ATTRS = u32(0);

class Reader {
  constructor(b) { this.b = b; this.p = 0; }
  u32() { const v = this.b.readUInt32BE(this.p); this.p += 4; return v; }
  u64() { const v = Number(this.b.readBigUInt64BE(this.p)); this.p += 8; return v; }
  bytes() { const n = this.u32(); if (this.p + n > this.b.length) throw new Error('повреждённый ответ'); const v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
  str() { return this.bytes().toString('utf8'); }
  attrs() {
    const f = this.u32(); const a = { size: 0, mode: 0, mtime: 0 };
    if (f & 1) a.size = this.u64();
    if (f & 2) this.p += 8;
    if (f & 4) a.mode = this.u32();
    if (f & 8) { this.p += 4; a.mtime = this.u32() * 1000; }
    if (f & 0x80000000) { let n = this.u32(); while (n--) { this.bytes(); this.bytes(); } }
    const kind = a.mode & 0o170000;
    a.dir = kind === 0o040000; a.link = kind === 0o120000; a.file = kind === 0o100000;
    return a;
  }
}

class SftpClient {
  constructor(child) {
    this.child = child; this.id = 0; this.wait = new Map(); this.chunks = []; this.size = 0; this.need = 0; this.closed = null; this.stderr = '';
    child.stdout.on('data', (d) => { try { this._feed(d); } catch (e) { this._end(e); } });
    child.stderr.on('data', (d) => { this.stderr = (this.stderr + d).slice(-4000); });
    child.stdin.on('error', () => {});
    child.on('error', (e) => this._end(e));
    child.on('close', () => this._end(new Error(this.stderr.trim() || 'соединение закрыто')));
  }

  async init() {
    const p = new Promise((ok, no) => { this.hello = { ok, no }; });
    this._write(T.INIT, u32(3));
    await p;
    return this;
  }

  _write(type, ...parts) {
    const body = Buffer.concat([Buffer.from([type]), ...parts]);
    this.child.stdin.write(Buffer.concat([u32(body.length), body]));
  }

  _feed(d) {
    this.chunks.push(d); this.size += d.length;
    for (;;) {
      if (!this.need) {
        if (this.size < 4) return;
        this._join(); this.need = this.chunks[0].readUInt32BE(0);
        if (!this.need || this.need > MAX_PACKET) throw new Error('сервер ответил не по протоколу SFTP');
        this._drop(4);
      }
      if (this.size < this.need) return;
      this._join();
      const pkt = this.chunks[0].subarray(0, this.need); this._drop(this.need); this.need = 0;
      this._packet(pkt);
    }
  }
  _join() { if (this.chunks.length > 1) this.chunks = [Buffer.concat(this.chunks)]; }
  _drop(n) { this.chunks = [this.chunks[0].subarray(n)]; this.size -= n; }

  _packet(pkt) {
    const type = pkt[0]; const r = new Reader(pkt.subarray(1));
    if (type === T.VERSION) { if (this.hello) this.hello.ok(); return; }
    const id = r.u32(); const w = this.wait.get(id); if (!w) return;
    this.wait.delete(id);
    if (type === T.STATUS) { const code = r.u32(); return code === 0 ? w.ok(null) : w.no(new SftpError(code)); }
    w.ok({ type, r });
  }

  _end(e) {
    if (this.closed) return;
    this.closed = e;
    if (this.hello) this.hello.no(e);
    for (const w of this.wait.values()) w.no(e);
    this.wait.clear();
    try { this.child.kill(); } catch (_) {}
  }
  close() { this._end(new Error('соединение закрыто')); }

  _call(type, ...parts) {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.id = (this.id + 1) >>> 0;
    return new Promise((ok, no) => { this.wait.set(id, { ok, no }); this._write(type, u32(id), ...parts); });
  }

  async realpath(p) { const { r } = await this._call(T.REALPATH, str(p)); r.u32(); return r.str(); }
  async stat(p) { return (await this._call(T.STAT, str(p))).r.attrs(); }
  async lstat(p) { return (await this._call(T.LSTAT, str(p))).r.attrs(); }
  async exists(p) { try { return await this.lstat(p); } catch (e) { if (e instanceof SftpError && e.code === 2) return null; throw e; } }
  mkdir(p) { return this._call(T.MKDIR, str(p), NO_ATTRS); }
  rmdir(p) { return this._call(T.RMDIR, str(p)); }
  remove(p) { return this._call(T.REMOVE, str(p)); }
  rename(a, b) { return this._call(T.RENAME, str(a), str(b)); }
  async _open(p, flags) { return (await this._call(T.OPEN, str(p), u32(flags), NO_ATTRS)).r.bytes(); }
  _close(h) { return this._call(T.CLOSE, str(h)); }

  async list(p) {
    const h = (await this._call(T.OPENDIR, str(p))).r.bytes(); const out = [];
    try {
      for (;;) {
        let res;
        try { res = await this._call(T.READDIR, str(h)); } catch (e) { if (e.code === 1) break; throw e; }
        for (let n = res.r.u32(); n > 0; n--) { const name = res.r.str(); res.r.bytes(); const a = res.r.attrs(); if (name !== '.' && name !== '..') out.push({ name, ...a }); }
      }
    } finally { await this._close(h).catch(() => {}); }
    return out;
  }

  // Скачать файл в fd (fs/promises FileHandle). onBytes(n) — сколько байт добавилось; signal — отмена.
  async download(p, fh, { onBytes = () => {}, signal } = {}) {
    const h = await this._open(p, OPEN.READ);
    try {
      let next = 0; let eof = false;
      const worker = async () => {
        while (!eof) {
          if (signal && signal.aborted) throw new Error('отменено');
          let at = next; next += CHUNK; let left = CHUNK;
          while (left > 0) { // сервер вправе отдать меньше, чем просили
            let res;
            try { res = await this._call(T.READ, str(h), u64(at), u32(left)); } catch (e) { if (e.code === 1) { eof = true; return; } throw e; }
            const d = res.r.bytes(); if (!d.length) { eof = true; return; }
            await fh.write(d, 0, d.length, at);
            at += d.length; left -= d.length; onBytes(d.length);
          }
        }
      };
      await settle(Array.from({ length: WINDOW }, worker));
    } finally { await this._close(h).catch(() => {}); }
  }

  async upload(fh, p, { onBytes = () => {}, signal } = {}) {
    const h = await this._open(p, OPEN.WRITE | OPEN.CREAT | OPEN.TRUNC);
    let ok = false;
    try {
      let next = 0; let eof = false;
      const worker = async () => {
        while (!eof) {
          if (signal && signal.aborted) throw new Error('отменено');
          const at = next; next += CHUNK; const buf = Buffer.alloc(CHUNK); let n = 0;
          while (n < CHUNK) { const { bytesRead } = await fh.read(buf, n, CHUNK - n, at + n); if (!bytesRead) { eof = true; break; } n += bytesRead; }
          if (n) { await this._call(T.WRITE, str(h), u64(at), str(buf.subarray(0, n))); onBytes(n); }
        }
      };
      await settle(Array.from({ length: WINDOW }, worker));
      ok = true;
    } finally { const c = this._close(h); if (ok) await c; else await c.catch(() => {}); } // ошибка закрытия = файл записан не полностью
  }
}

// Ждём всех: иначе после первой ошибки остальные ещё писали бы в уже закрытый файл.
async function settle(list) { const bad = (await Promise.allSettled(list)).find((r) => r.status === 'rejected'); if (bad) throw bad.reason; }

module.exports = { SftpClient, SftpError };
