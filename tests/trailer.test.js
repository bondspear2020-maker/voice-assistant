// Трейлеры дорам: источник (IMDb → YouTube), размер окна, закрытие при уходе мыши — без Electron и сети.
const assert = require('assert');
const APP = process.argv[2];
const { TrailerFinder, TrailerPopup, pickMp4, matches, popupBounds, shouldClose } = require(APP + '/src/trailer.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what) => { for (let i = 0; i < 100; i++) { if (f()) return; await wait(20); } throw new Error('не дождались: ' + what); };
const U = (q, h) => ({ url: `https://imdb-video.media-imdb.com/vi1/${q}.mp4?Expires=1`, videoMimeType: 'MP4', displayName: { value: h } });
const vr = (id, title, len = '1:30') => ({ videoRenderer: { videoId: id, title: { runs: [{ text: title }] }, lengthText: { simpleText: len } } });
const page = (list) => `<script>var ytInitialData = ${JSON.stringify({ contents: list })};</script>`;
(async () => {
  // MP4 до 1080p, только с серверов IMDb
  assert.match(pickMp4([U('a', '480p'), U('b', '1080p'), U('c', '2160p'), { url: 'https://imdb-video.media-imdb.com/x.m3u8', videoMimeType: 'M3U8' }]), /\/b\.mp4/);
  assert.strictEqual(pickMp4([{ url: 'https://evil.com/a.mp4', videoMimeType: 'MP4' }]), ''); assert.strictEqual(pickMp4(null), '');
  // тот ли это ролик
  assert.ok(matches('Queen of Tears | Official Trailer | Netflix', ['Королева слёз', 'Queen of Tears']));
  assert.ok(matches('Королева слез — русский трейлер', ['Королева слёз'])); assert.ok(matches('눈물의여왕 티저', ['눈물의 여왕']));
  assert.ok(!matches('Queen of Tears OST', ['Queen of Tears'])); assert.ok(!matches('Queen of Tears trailer reaction', ['Queen of Tears'])); assert.ok(!matches('Goblin trailer', ['Queen of Tears']));

  // окно: три четверти экрана по центру; второй монитор — со сдвигом
  assert.deepStrictEqual(popupBounds({ x: 0, y: 0, width: 1920, height: 1080 }), { x: 240, y: 135, width: 1440, height: 810 });
  assert.strictEqual(popupBounds({ x: 1920, y: 0, width: 1000, height: 800 }).x, 2045);
  // мышь: в окне — открыто, вышла — закрыть; обложка в стороне — открыто, пока мышь на ней, и есть время доехать
  const P = { x: 100, y: 100, width: 100, height: 100 };
  let s = { entered: false, anchor: { x: 0, y: 0, width: 20, height: 20 }, since: 0 };
  assert.ok(!shouldClose(s, { x: 10, y: 10 }, P, 1000)); assert.ok(!shouldClose(s, { x: 50, y: 50 }, P, 2000)); assert.ok(!shouldClose(s, { x: 150, y: 150 }, P, 9000));
  assert.ok(shouldClose(s, { x: 50, y: 50 }, P, 9100), 'вышла за окно');
  s = { entered: false, anchor: null, since: 0 };
  assert.ok(!shouldClose(s, { x: 1, y: 1 }, P, 1000)); assert.ok(shouldClose(s, { x: 1, y: 1 }, P, 2600), 'в окно так и не пришла');

  // поиск
  let imdbMode = 'mp4', calls = 0;
  const fetchImpl = async (url, o) => {
    calls++;
    if (url.includes('graphql.imdb')) {
      const q = JSON.parse(o.body).query;
      const title = q.includes('VANames') ? { titleText: { text: 'Queen of Tears' }, originalTitleText: { text: '눈물의 여왕' } } : { latestTrailer: imdbMode === 'mp4' ? { playbackURLs: [U('t', '720p')] } : null };
      return { ok: true, status: 200, json: async () => (imdbMode === 'err' && !q.includes('VANames') ? { errors: [{ message: 'x' }] } : { data: { title } }) };
    }
    return { ok: true, status: 200, text: async () => page([vr('aaaaaaaaaaa', 'Queen of Tears Official Trailer'), vr('bbbbbbbbbbb', 'Другое — трейлер'), vr('ccccccccccc', 'Queen of Tears trailer full', '59:00'), vr('ddddddddddd', 'Королева слёз. Тизер')]) };
  };
  const it = { id: 'tt1234567', type: 'tv', title: 'Королева слёз', year: 2024 };
  const f = new TrailerFinder({ fetchImpl });
  assert.match(await f.imdb(it), /t\.mp4/); const c = calls; await f.imdb(it); assert.strictEqual(calls, c, 'второй раз — из памяти');
  assert.deepStrictEqual(await f.youtube(it), ['aaaaaaaaaaa', 'ddddddddddd']);
  imdbMode = 'err'; await assert.rejects(new TrailerFinder({ fetchImpl }).imdb(it), /IMDb/);

  // окно целиком, с заглушкой Electron
  const { EventEmitter } = require('events');
  const wins = [], opened = []; let cursor = { x: 960, y: 540 }, closed = 0;
  const bad = new Set(['aaaaaaaaaaa']);
  class BW extends EventEmitter {
    constructor(o) { super(); this.o = o; this.msgs = []; this.vis = false; this.dead = false; wins.push(this);
      const wc = this.webContents = new EventEmitter(); wc.send = (_c, m) => this.msgs.push(m); wc.setWindowOpenHandler = () => {};
      const self = this; wc.mainFrame = { get frames() { const m = self.msgs.at(-1); return m && m.kind === 'yt' ? [{ url: 'https://www.youtube.com/embed/' + m.id, executeJavaScript: async () => (bad.has(m.id) ? 'bad' : 'ok') }] : []; } }; }
    async loadFile() {} showInactive() { this.vis = true; } isVisible() { return this.vis; } isDestroyed() { return this.dead; } isFullScreen() { return false; } getBounds() { return this.o; }
    destroy() { this.dead = true; this.emit('closed'); }
  }
  const ipcMain = new EventEmitter();
  const own = { isDestroyed: () => false, isVisible: () => true, getBounds: () => ({}), getContentBounds: () => ({ x: 570, y: 350 }), webContents: { getZoomFactor: () => 1 } };
  const electron = { BrowserWindow: BW, ipcMain, screen: { getCursorScreenPoint: () => cursor, getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
    session: { fromPartition: () => ({ setPermissionRequestHandler() {}, webRequest: { onBeforeSendHeaders() {} } }) } };
  imdbMode = 'mp4';
  const p = new TrailerPopup({ electron, owner: () => own, openLink: (u) => opened.push(u), onClosed: () => closed++, finder: new TrailerFinder({ fetchImpl }), log: () => {} });
  const rect = { x: 10, y: 10, width: 104, height: 156 };
  p.open(it, rect);
  await until(() => wins[0] && wins[0].msgs.at(-1) && wins[0].msgs.at(-1).kind === 'mp4', 'видео IMDb');
  assert.strictEqual(wins[0].o.width, 1440); assert.ok(wins[0].vis);
  // MP4 не заиграл → YouTube, запрещённый ролик пропущен
  ipcMain.emit('trailer:failed', { sender: wins[0].webContents });
  await until(() => wins[0].msgs.at(-1).id === 'ddddddddddd', 'второй ролик YouTube');
  await wait(200); assert.ok(!wins[0].dead, 'мышь в окне — открыто');
  cursor = { x: 5, y: 5 }; await until(() => wins[0].dead, 'закрытие при уходе мыши'); assert.strictEqual(closed, 1);
  // новая обложка заменяет окно; кнопка IMDb
  cursor = { x: 960, y: 540 };
  p.open(it, rect); p.open({ ...it, id: 'tt7654321' }, rect);
  assert.ok(wins[1].dead && !wins[2].dead); await wait(100); assert.strictEqual(closed, 1);
  ipcMain.emit('trailer:page', { sender: {} }); assert.strictEqual(opened.length, 0, 'чужое окно не слушаем');
  ipcMain.emit('trailer:page', { sender: wins[2].webContents }); assert.deepStrictEqual(opened, ['https://www.imdb.com/title/tt7654321/']); assert.ok(wins[2].dead);
  assert.strictEqual(await p.open({ id: '../x' }, rect), false);
  // ничего нет — понятный текст
  const p2 = new TrailerPopup({ electron, owner: () => own, openLink() {}, finder: { imdb: async () => '', youtube: async () => [] }, log: () => {} });
  await p2.open(it, rect); assert.deepStrictEqual(wins.at(-1).msgs.at(-1), { kind: 'none', text: 'Трейлер не нашёлся.' }); p2.close();
  console.log('trailer: ок'); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
