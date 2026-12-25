'use strict';
// «Собеседование» (модуль «Карьера»): базовые вопросы с готовыми ответами по всем навыкам из «Обо мне».
// Без квиза, проверки и Claude — карточка в чате: термины и основы уровня Junior и Strong Middle.
const { BANK, LEVEL_NAMES } = require('./interview-bank');

const STACK_SKILLS = { php: ['PHP', 'Laravel'], node: ['Node.js', 'JavaScript', 'TypeScript'], python: ['Python'], java: ['Java', 'Spring'], go: ['Go'], dotnet: ['.NET / C#'], ruby: ['Ruby / Rails'] };
const COMMON_SKILLS = ['SQL', 'REST API', 'OOP / SOLID', 'Git'];
const KEYS = new Map(Object.keys(BANK).map((k) => [k.toLowerCase(), k]));

// Голосом: «устрой собеседование», «вопросы на собеседование», «потренируй меня к собеседованию»
function parseInterview(text) {
  const t = String(text || '').toLowerCase().replace(/ё/g, 'е').replace(/[.,!?…]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 200 || !/собеседовани|интервью|interview/.test(t)) return null;
  if (/напомн|календар|встреч|назнач|перенес|отмен|запиши|в \d|завтра|послезавтра|понедельник|вторник|сред[уа]|четверг|пятниц|суббот|воскресень|письм|ответь|напиши|результат|итог/.test(t)) return null;
  if (/^(собеседование|интервью|mock interview|interview)$/.test(t) || /квиз|тест|вопрос|устрой|проведи|потренир|тренир|подготов|репетиц|пройти|пройду|начн|начать|давай|открой|покажи|запусти|хочу|проверь меня|спроси/.test(t)) return { action: 'open' };
  return null;
}

// Профиль «Карьеры» → { byStack, total, missing, skills: [{ name, items: [{ level, q, a }] }] }
// missing — навыки, вписанные вручную, по которым вопросов в базе нет. Навыков нет совсем — берём стек и общие темы.
function buildInterview(profile = {}) {
  const own = (profile.skills || []).map((s) => String(s.name || '').trim()).filter(Boolean);
  const byStack = !own.length;
  const names = byStack ? [...(profile.stacks || ['php', 'node']).flatMap((s) => STACK_SKILLS[s] || []), ...COMMON_SKILLS] : own;
  const found = new Set(), missing = [];
  for (const n of names) { const k = KEYS.get(n.toLowerCase()); if (k) found.add(k); else missing.push(n); }
  const skills = [...found].map((name) => ({ name, items: BANK[name].map(([level, q, a]) => ({ level, q, a })) }));
  return { byStack, missing, skills, levels: LEVEL_NAMES, total: skills.reduce((s, x) => s + x.items.length, 0) };
}

module.exports = { buildInterview, parseInterview };
