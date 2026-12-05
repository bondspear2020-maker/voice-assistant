// Отложенная отправка писем. Gmail не даёт планировать отправку через IMAP/SMTP, поэтому письма
// ждут здесь (scheduled.json в папке настроек) и уходят, пока программа запущена.
// Если время пропущено (компьютер спал или был выключен) больше чем на LATE_MS — письмо само не уходит,
// а помечается «просроченным»: пользователь решает, отправить его сейчас или отменить.
const fs = require('fs');
const crypto = require('crypto');

const LATE_MS = 15 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const MAX_TRIES = 3;
const KEEP_DONE = 30; // сколько отправленных/отменённых хранить для истории

class MailScheduler {
  constructor(file, sendFn, notify = () => {}) {
    this.file = file;
    this.sendFn = sendFn; // async (job) => void
    this.notify = notify; // (event, job, extra) => void
    this.jobs = this._load();
    this.timer = null;
    this.busy = false;
  }

  _load() {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(j) ? j : [];
    } catch (_) { return []; }
  }

  _save() {
    const active = this.jobs.filter((j) => ['pending', 'overdue', 'failed'].includes(j.status));
    const done = this.jobs.filter((j) => !active.includes(j)).slice(-KEEP_DONE);
    this.jobs = [...active, ...done];
    fs.writeFileSync(this.file, JSON.stringify(this.jobs, null, 2));
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 15000);
    setTimeout(() => this.tick(), 3000); // после запуска — проверить пропущенное
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  add({ to, subject, text, replyToUid, sendAt }) {
    const when = new Date(sendAt);
    const job = {
      id: crypto.randomBytes(3).toString('hex'),
      to, subject: subject || '', text, replyToUid: replyToUid || null,
      sendAt: when.toISOString(), createdAt: new Date().toISOString(), status: 'pending', tries: 0
    };
    this.jobs.push(job);
    this._save();
    return job;
  }

  active() { return this.jobs.filter((j) => ['pending', 'overdue', 'failed'].includes(j.status)).sort((a, b) => a.sendAt.localeCompare(b.sendAt)); }

  get(id) { return this.jobs.find((j) => j.id === String(id || '').trim()); }

  cancel(id) {
    const j = this.get(id);
    if (!j || !['pending', 'overdue', 'failed'].includes(j.status)) return null;
    j.status = 'cancelled';
    this._save();
    return j;
  }

  // Отправить сейчас (для просроченного или по просьбе «отправь сразу»).
  async sendNow(id) {
    const j = this.get(id);
    if (!j || !['pending', 'overdue', 'failed'].includes(j.status)) return null;
    await this._send(j, true);
    return j;
  }

  async _send(j, manual = false) {
    try {
      j.tries = (j.tries || 0) + 1;
      await this.sendFn(j);
      j.status = 'sent';
      j.sentAt = new Date().toISOString();
      this._save();
      this.notify('sent', j);
    } catch (e) {
      j.lastError = e.message;
      if (manual || j.tries >= MAX_TRIES) {
        j.status = 'failed';
        this._save();
        this.notify('failed', j, e.message);
        if (manual) throw e;
      } else {
        j.retryAt = new Date(Date.now() + RETRY_MS).toISOString(); // временная ошибка сети — повторим
        this._save();
      }
    }
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = Date.now();
      for (const j of this.jobs) {
        if (j.status !== 'pending') continue;
        const due = new Date(j.sendAt).getTime();
        if (due > now) continue;
        if (j.retryAt && new Date(j.retryAt).getTime() > now) continue;
        if (!j.tries && now - due > LATE_MS) {
          j.status = 'overdue';
          this._save();
          this.notify('overdue', j);
          continue;
        }
        await this._send(j);
      }
    } finally {
      this.busy = false;
    }
  }
}

module.exports = { MailScheduler, LATE_MS };
