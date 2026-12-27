// Терминал в чате: команда, набранная в чате, выполняется сразу и без нейросети; всё остальное идёт дальше (Qwen, Claude).
// Каждая команда — отдельный запуск оболочки; папка (cd) и окружение Python (activate) переносятся на следующую.
const { spawn } = require('child_process');
const os = require('os');
const WIN = process.platform === 'win32';
const MARK = '\x01VA';

// Английские слова, которые бывают и командой, и началом обычной фразы («find the best laptop»)
const WORDS = new Set('at bind break continue cut date dir do echo exec expect factor file find fold for format free function get help history host if install join kill last let link local look mail make man more mount move nice open paste print read return search select sleep sort split start stat stop strings sum sync tell test time top touch type unlink users view wait watch what where which while who whatis write yes'.split(' '));
// Настоящий терминал нужен тем, кто рисует экран или ждёт ответа
const SCREEN = /^(sudo|su|passwd|nano|vi|vim|nvim|emacs|htop|btop|top|less|more|mc|tmux|screen|ssh|sftp|ftp|telnet|watch|ncdu|nmtui|lazydocker)$/;
const REPL = /^(python[\d.]*|py|node|bash|sh|zsh|fish|php|psql|mysql|mariadb|redis-cli|sqlite3|mongosh|irb|ipython|powershell|pwsh|cmd)$/;
const INTERACTIVE = /^docker(\s+compose|-compose)?\s+(exec|run)\b.*\s(-[a-z]*t[a-z]*|--tty)\b/;
const DANGER = /(^|[\s;&|(])(rm\s+(-\S+\s+)*(-[a-z]*[rR]|--recursive)|mkfs\S*|dd\s[^\n]*\bof=|shutdown|reboot|poweroff|halt|docker\s+(system|volume|image|container|builder)\s+prune|docker\s+volume\s+rm|docker(\s+compose|-compose)\s+down\s[^\n]*(-v|--volumes)\b|git\s+(reset\s+--hard|clean\s+-\S*f)|format(\.com)?\s+[a-z]:|(remove-item|rmdir|rd|del|erase|ri)\s[^\n]*(-r\w*|\/s)\b|(stop|restart)-computer)/i;

// Разбор: null — это не команда, иначе { command, word, forced }
function parse(text) {
  let t = String(text || '').trim(); let forced = false;
  if (/^[$>]\s*\S/.test(t)) { t = t.replace(/^[$>]\s*/, ''); forced = true; }
  if (/^who\s*am\s*i\s*\??$/i.test(t)) return { command: 'whoami', word: 'whoami', forced };
  const body = t.replace(/^([A-Za-z_]\w*=\S*\s+)+/, ''); // FOO=1 команда
  const m = /^((?:\.{1,2}|~)?[\w./\\:+~-]*[\w.])(?=$|[\s;|&<>()])/.exec(body);
  if (!m || (!forced && /^\d+([.,]\d+)?$/.test(m[1]))) return forced ? { command: t, word: '', forced } : null;
  let word = m[1];
  if (/^[A-Z][a-z]+$/.test(word)) { t = t.slice(0, t.length - body.length) + word.toLowerCase() + body.slice(word.length); word = word.toLowerCase(); } // «Whoami», «Ls» — с большой буквы пишет автозамена
  if (!forced) {
    const rest = body.slice(m[1].length).trim();
    const shell = /[-/\\.|=$*"'<>;&~\d]/.test(rest.replace(/[.?!]+$/, ''));
    if (/\?$/.test(rest) && !shell) return null;
    if (WORDS.has(word) && rest && !shell && rest.split(/\s+/).length > 1) return null;
    if (/^(https?|ftp):/i.test(word)) return null;
  }
  return { command: t, word, forced };
}
const needsScreen = (c) => {
  const t = c.trim(); const [w, ...a] = t.split(/\s+/);
  if (SCREEN.test(w)) return !(a.length === 1 && /^(--version|--help|-V)$/.test(a[0])) && !(w === 'top' && /(^|\s)-\w*b/.test(t));
  return (REPL.test(w) && !a.length) || INTERACTIVE.test(t);
};
const isDanger = (c) => DANGER.test(c);

const sq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const pq = (s) => `'${String(s).replace(/['‘’]/g, '$&$&')}'`;
function shScript(command, st) {
  return ['[ -f ~/.profile ] && . ~/.profile >/dev/null 2>&1', '[ -n "$LANG$LC_ALL" ] || export LANG=C.UTF-8', 'export TERM=dumb PAGER=cat GIT_PAGER=cat SYSTEMD_PAGER=cat', 'll() { ls -alF "$@"; }', 'la() { ls -A "$@"; }',
    st.cwd ? `cd ${sq(st.cwd)} 2>/dev/null` : '', st.venv ? `[ -f ${sq(st.venv + '/bin/activate')} ] && . ${sq(st.venv + '/bin/activate')}` : '',
    command, `__va=$?; printf '\\001VA%s\\001%s\\001' "$PWD" "$VIRTUAL_ENV"; exit $__va`].filter(Boolean).join('\n');
}
function psScript(command, st) {
  return ["$ProgressPreference='SilentlyContinue'", '$OutputEncoding=[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false', 'Remove-Item alias:curl,alias:wget -ErrorAction SilentlyContinue',
    st.cwd ? `Set-Location -LiteralPath ${pq(st.cwd)} -ErrorAction SilentlyContinue` : '', st.venv ? `if(Test-Path ${pq(st.venv + '\\Scripts\\Activate.ps1')}){. ${pq(st.venv + '\\Scripts\\Activate.ps1')}}` : '',
    '$global:LASTEXITCODE=0', `. {\n${command}\n} | Out-String -Stream -Width 160 | ForEach-Object { [Console]::Out.WriteLine($_.TrimEnd()) }`, // Out-Default без окна консоли печатает таблицы пустыми
    "[Console]::Out.Write([char]1+'VA'+(Get-Location).ProviderPath+[char]1+$env:VIRTUAL_ENV+[char]1)", 'exit $LASTEXITCODE'].filter(Boolean).join('\n');
}
const psArgs = (script) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
const checkSh = (w) => `case ${sq(w)} in ll|la) exit 0;; esac; command -v ${sq(w)} >/dev/null 2>&1`;
const checkPs = (w) => `if(Get-Command -Name ([Management.Automation.WildcardPattern]::Escape(${pq(w)})) -ErrorAction SilentlyContinue){exit 0}else{exit 1}`;

class Terminal {
  // tunnel: () => Tunnel — для ноутбуков; device = null — этот компьютер
  constructor({ tunnel } = {}) { this.tunnel = tunnel; this.state = new Map(); this.known = new Set(); this.child = null; this.job = null; this.stopped = false; }
  st(device) { const k = device ? device.id : ''; if (!this.state.has(k)) this.state.set(k, { cwd: '', venv: '' }); return this.state.get(k); }
  async raw(device, script, onData) {
    const win = device ? device.os === 'windows' : WIN;
    if (device) {
      const job = 'chat' + Date.now() + Math.random(); this.job = job;
      try { return await this.tunnel().exec(device, { job, cwd: '', command: win ? 'powershell ' + psArgs(script).join(' ') : script }, (x) => onData(x.text, x.err)); } finally { this.job = null; }
    }
    return new Promise((resolve, reject) => {
      const c = WIN ? spawn('powershell.exe', psArgs(script), { cwd: os.homedir(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
        : spawn('bash', ['-c', script], { cwd: os.homedir(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      this.child = c;
      for (const [s, err] of [[c.stdout, false], [c.stderr, true]]) { const d = new TextDecoder(); s.on('data', (b) => onData(d.decode(b, { stream: true }).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ''), err)); }
      c.on('error', (e) => { this.child = null; reject(e); });
      // exit, а не close: «сервер &» остаётся работать и держал бы вывод открытым
      c.on('exit', (code) => setTimeout(() => { this.child = null; c.stdout.destroy(); c.stderr.destroy(); resolve({ code }); }, 80));
    });
  }
  async exists(device, word) {
    if (!word || /[\\/]/.test(word)) return true;
    const key = (device ? device.id : '') + ' ' + word; if (this.known.has(key)) return true;
    const st = this.st(device); const win = device ? device.os === 'windows' : WIN;
    // проверяем в той же папке и окружении, где команда будет выполняться
    const r = await this.raw(device, win ? psScript(checkPs(word), st) : shScript(checkSh(word) + ' || exit 1', st), () => {});
    if (r.code === 0) this.known.add(key); return r.code === 0;
  }
  async run(device, command, onText = () => {}) {
    const st = this.st(device); const win = device ? device.os === 'windows' : WIN; this.stopped = false;
    let tail = '', buf = '', timer = null;
    const flush = () => { clearTimeout(timer); timer = null; if (buf) { const b = buf; buf = ''; onText(b); } };
    const put = (t) => { buf = (buf + t).slice(-60000); if (!timer) timer = setTimeout(flush, 60); };
    const r = await this.raw(device, win ? psScript(command, st) : shScript(command, st), (t, err) => {
      if (err) return put(t);
      if (tail) { tail = (tail + t).slice(0, 8000); return; }
      const i = t.indexOf('\x01'); if (i < 0) return put(t);
      if (i) put(t.slice(0, i)); tail = t.slice(i);
    });
    const m = /^\x01VA([^\x01]*)\x01([^\x01]*)\x01/.exec(tail);
    if (m) { st.cwd = m[1].trim() || st.cwd; st.venv = m[2].trim(); } else if (tail && !tail.startsWith(MARK)) put(tail);
    flush();
    return { code: r.code, stopped: this.stopped, cwd: st.cwd };
  }
  stop() {
    this.stopped = true;
    if (this.job) this.tunnel().stopExec(this.job);
    const c = this.child; if (!c) return;
    if (WIN) spawn('taskkill', ['/PID', String(c.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
    else { try { process.kill(-c.pid, 'SIGINT'); } catch (_) {} setTimeout(() => { if (this.child === c) { try { process.kill(-c.pid, 'SIGKILL'); } catch (_) {} } }, 1500); }
  }
}
module.exports = { sq, pq, Terminal, parse, needsScreen, isDanger, shScript, psScript };
