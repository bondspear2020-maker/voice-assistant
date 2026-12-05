'use strict';
// Погода: Open-Meteo (без ключа, данные национальных метеослужб; геокодер на русском).
// Gismeteo и аналоги дают API только по платному ключу, поэтому здесь Open-Meteo.

const CODES = {
  0: 'ясно', 1: 'преимущественно ясно', 2: 'переменная облачность', 3: 'пасмурно', 45: 'туман', 48: 'изморозь и туман',
  51: 'лёгкая морось', 53: 'морось', 55: 'сильная морось', 56: 'ледяная морось', 57: 'сильная ледяная морось',
  61: 'небольшой дождь', 63: 'дождь', 65: 'сильный дождь', 66: 'ледяной дождь', 67: 'сильный ледяной дождь',
  71: 'небольшой снег', 73: 'снег', 75: 'сильный снегопад', 77: 'снежная крупа',
  80: 'небольшие ливни', 81: 'ливни', 82: 'сильные ливни', 85: 'снежные ливни', 86: 'сильные снежные ливни',
  95: 'гроза', 96: 'гроза с градом', 99: 'сильная гроза с градом'
};
const describe = (c) => CODES[c] || 'без особенностей';

function temp(t) {
  const n = Math.round(t);
  return n > 0 ? `плюс ${n}` : n < 0 ? `минус ${-n}` : 'ноль';
}

async function getJson(url, fetchImpl) {
  let res;
  try { res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) }); }
  catch (e) { throw new Error('Нет связи с сервисом погоды: ' + (e.cause && e.cause.code ? e.cause.code : e.message)); }
  if (!res.ok) throw new Error('Сервис погоды ответил ' + res.status);
  return res.json();
}

const geoCache = new Map();
async function geocode(city, country, fetchImpl) {
  const key = city.toLowerCase() + '|' + country;
  if (geoCache.has(key)) return geoCache.get(key);
  const j = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=10&language=ru&format=json`, fetchImpl);
  const list = j.results || [];
  const g = list.find((r) => r.country_code === country) || list[0];
  if (!g) throw new Error(`Не нашёл город «${city}».`);
  const r = { lat: g.latitude, lon: g.longitude, name: g.name };
  geoCache.set(key, r);
  return r;
}

// «в Харькове», «во Львове», «в Одессе»: предложный падеж названия города (правила + исключения).
const CITY_SPECIAL = {
  'львов': 'во Львове', 'кривой рог': 'в Кривом Роге', 'сумы': 'в Сумах', 'черкассы': 'в Черкассах', 'ровно': 'в Ровно',
  'запорожье': 'в Запорожье', 'ивано-франковск': 'в Ивано-Франковске', 'каменец-подольский': 'в Каменце-Подольском',
  'белая церковь': 'в Белой Церкви', 'нью-йорк': 'в Нью-Йорке', 'санкт-петербург': 'в Санкт-Петербурге', 'ростов-на-дону': 'в Ростове-на-Дону'
};
function inCity(name) {
  const n = String(name || '').trim();
  const low = n.toLowerCase().replace(/ё/g, 'е');
  if (CITY_SPECIAL[low]) return CITY_SPECIAL[low];
  if (!/^[А-Яа-яЁёІіЇїЄєҐґ' -]+$/.test(n)) return 'в городе ' + n;
  // склоняется последнее слово/часть через дефис
  const m = n.match(/^(.*?)([А-Яа-яЁёІіЇїЄєҐґ']+)$/);
  const head = m[1], w = m[2], l = w.toLowerCase();
  let out;
  if (/ий$/.test(l)) out = w.slice(0, -2) + 'ом';
  else if (/ия$/.test(l)) out = w.slice(0, -1) + 'и';
  else if (/ец$/.test(l)) out = w.slice(0, -2) + 'це';
  else if (/[аяь]$/.test(l)) out = w.slice(0, -1) + 'е';
  else if (/й$/.test(l)) out = w.slice(0, -1) + 'е';
  else if (/ы$/.test(l)) out = w.slice(0, -1) + 'ах';
  else if (/[оеёиуюэ]$/.test(l)) out = w; // не склоняется
  else out = w + 'е';
  const prep = /^[вф][бвгджзклмнпрстфхцчшщ]/i.test(n) ? 'во' : 'в';
  return `${prep} ${head}${out}`;
}

function feelWord(t) {
  if (t <= -10) return 'очень холодная';
  if (t < 0) return 'холодная';
  if (t < 10) return 'прохладная';
  if (t < 25) return 'тёплая';
  if (t < 33) return 'жаркая';
  return 'очень жаркая';
}

const SNOW = [71, 73, 75, 77, 85, 86];
function advice({ t, max, code, precip, wind }) {
  const a = [];
  if (precip >= 40) a.push(SNOW.includes(code) ? 'На улице скользко' : 'Захватите зонт');
  if (t <= -10) a.push('Одевайтесь очень тепло');
  else if (t < 0) a.push('Одевайтесь теплее');
  else if (t < 10) a.push('Возьмите куртку');
  else if (t >= 28) a.push('Жарко, возьмите воду');
  else if (code <= 1 && max >= 22) a.push('Не забудьте солнечные очки');
  if (wind >= 10) a.push('Ветрено');
  return a.slice(0, 2).join('. ');
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// Только температура сейчас: «Температура за окном минус 5.»
async function getCurrentTemp({ city, country = 'UA', fetchImpl = fetch } = {}) {
  city = String(city || '').trim();
  if (!city) return { ok: false, text: 'Город для погоды не указан — задайте его в настройках.' };
  try {
    const g = await geocode(city, country, fetchImpl);
    const j = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${g.lat}&longitude=${g.lon}&current=temperature_2m&timezone=auto`, fetchImpl);
    return { ok: true, text: `Температура за окном ${temp(j.current.temperature_2m)}.` };
  } catch (e) { return { ok: false, text: e.message }; }
}

// day: 'today' | 'tomorrow'. Возвращает {ok, text}.
async function getWeather({ city, country = 'UA', day = 'today', fetchImpl = fetch } = {}) {
  city = String(city || '').trim();
  if (!city) return { ok: false, text: 'Город для погоды не указан — задайте его в настройках.' };
  try {
    const g = await geocode(city, country, fetchImpl);
    const j = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${g.lat}&longitude=${g.lon}` +
      '&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max' +
      '&wind_speed_unit=ms&timezone=auto&forecast_days=2', fetchImpl);
    const i = day === 'tomorrow' ? 1 : 0;
    const d = j.daily;
    const max = d.temperature_2m_max[i], min = d.temperature_2m_min[i];
    const today = i === 0 && j.current;
    const t = today ? j.current.temperature_2m : max;
    const code = today ? j.current.weather_code : d.weather_code[i];
    let line = cap(describe(code)) + (today ? `, ${temp(t)}` : '');
    if (today && Math.abs(j.current.apparent_temperature - t) >= 3) line += `, ощущается как ${temp(j.current.apparent_temperature)}`;
    line += `; днём до ${temp(max)}, ночью до ${temp(min)}.`;
    const precip = (d.precipitation_probability_max && d.precipitation_probability_max[i]) || 0;
    const wind = (d.wind_speed_10m_max && d.wind_speed_10m_max[i]) || 0;
    const out = [`Погода ${inCity(g.name)}${i ? ' завтра' : ''} ${feelWord(t)}.`, line];
    if (precip >= 30) out.push(`Вероятность осадков ${precip} процентов.`);
    if (wind >= 8) out.push(`Ветер до ${Math.round(wind)} метров в секунду.`);
    const adv = advice({ t, max, code, precip, wind });
    if (adv) out.push(adv + '.');
    return { ok: true, text: out.join(' ') };
  } catch (e) { return { ok: false, text: e.message }; }
}

// ---------- Фон чата по погоде ----------
// Сейчас за окном: код погоды, температура, ветер (м/с, откуда дует), день/ночь.
async function getConditions({ city, country = 'UA', fetchImpl = fetch } = {}) {
  city = String(city || '').trim();
  if (!city) return { ok: false, text: 'Город для погоды не указан.' };
  try {
    const g = await geocode(city, country, fetchImpl);
    const j = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${g.lat}&longitude=${g.lon}` +
      '&current=temperature_2m,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,precipitation,cloud_cover,is_day' +
      '&wind_speed_unit=ms&timezone=auto', fetchImpl);
    const c = j.current || {};
    return {
      ok: true, city: g.name, t: c.temperature_2m, code: c.weather_code, wind: c.wind_speed_10m || 0, gusts: c.wind_gusts_10m || 0,
      windDir: c.wind_direction_10m || 0, precip: c.precipitation || 0, cloud: c.cloud_cover || 0, isDay: c.is_day !== 0
    };
  } catch (e) { return { ok: false, text: e.message }; }
}

const SCENE_NAME = {
  snow: 'снегопад', rain: 'дождь', storm: 'гроза', wind: 'ветер', sun: 'солнце', heat: 'жара', clouds: 'облака',
  fog: 'туман', night: 'звёздная ночь', frost: 'мороз', none: 'без фона'
};
// Погода → сцена фона. intensity: 1 — слабо, 2 — средне, 3 — сильно.
function sceneOf(c) {
  const code = Number(c.code) || 0, t = Number(c.t), wind = Math.max(Number(c.wind) || 0, (Number(c.gusts) || 0) * 0.6);
  const base = { wind, windDir: Number(c.windDir) || 0, isDay: c.isDay !== false, t };
  const lvl = (light, heavy) => (heavy.includes(code) ? 3 : light.includes(code) ? 1 : 2);
  let scene, intensity = 2;
  if (code >= 95) { scene = 'storm'; intensity = code === 95 ? 2 : 3; }
  else if (SNOW.includes(code)) { scene = 'snow'; intensity = lvl([71, 77, 85], [75, 86]); }
  else if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    // при морозе осадки рисуем снегом
    scene = t <= 0 && ![66, 67].includes(code) ? 'snow' : 'rain';
    intensity = lvl([51, 56, 61, 80], [55, 57, 65, 67, 82]);
  }
  else if (code === 45 || code === 48) scene = 'fog';
  else if (wind >= 9) { scene = 'wind'; intensity = wind >= 14 ? 3 : 2; }
  else if (code <= 1 && t <= -3) scene = 'frost';
  else if (code <= 1) scene = !base.isDay ? 'night' : t >= 27 ? 'heat' : 'sun';
  else scene = !base.isDay && code === 2 ? 'night' : 'clouds';
  if (scene === 'clouds' && t <= -3) scene = 'frost';
  return { ...base, scene, intensity, label: SCENE_NAME[scene] };
}
// Без города — по времени года.
function seasonScene(d = new Date()) {
  const m = d.getMonth();
  const scene = m === 11 || m <= 1 ? 'snow' : m >= 5 && m <= 7 ? 'sun' : 'clouds';
  return { scene, intensity: 1, wind: 2, windDir: 270, isDay: d.getHours() >= 7 && d.getHours() < 18, t: null, label: SCENE_NAME[scene] };
}

module.exports = { getCurrentTemp, getWeather, getConditions, sceneOf, seasonScene, SCENE_NAME, describe, temp, inCity, feelWord, advice };
