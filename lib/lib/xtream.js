'use strict';

/**
 * الاتصال بسيرفر سبايدر (Xtream Codes).
 *
 * المصدر بقى رابط الـ m3u اللي بيتكتب في لوحة التحكم، مش متغيرات البيئة.
 * من الرابط بنطلع نفس اللي السيرفر محتاجه:
 *   http://host:8080/get.php?username=U&password=P&type=m3u_plus
 *   => base = http://host:8080   user = U   pass = P
 *
 * ولو اللوحة لسه فاضية، بنرجع لمتغيرات البيئة القديمة (XTREAM_BASE/USER/PASS)
 * عشان الموقع يفضل شغال زي ما هو قبل ما الرابط يتكتب.
 *
 * مفيش أي باسورد مكتوب في الكود.
 */

const TIMEOUT_MS = Number(process.env.XTREAM_TIMEOUT_MS) || 25000;

/* --------------------------- قراءة رابط الـ m3u --------------------------- */

/**
 * بيحوّل رابط m3u لإعدادات السيرفر.
 * بيرجّع { ok:true, source } أو { ok:false, error } برسالة عربي واضحة.
 */
function parseM3uSource(rawUrl) {
  const text = String(rawUrl == null ? '' : rawUrl).trim();
  if (!text) return { ok: false, error: 'مفيش رابط m3u. الصق رابط السيرفر الأول.' };

  let url;
  try {
    url = new URL(text);
  } catch (err) {
    return { ok: false, error: 'الرابط مش سليم. لازم يبدأ بـ http:// أو https://' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'الرابط لازم يبدأ بـ http:// أو https://' };
  }

  let user = url.searchParams.get('username') || '';
  let pass = url.searchParams.get('password') || '';

  // بعض السيرفرات بتحط اليوزر والباسورد في المسار: /USER/PASS/1234.m3u
  if (!user || !pass) {
    const parts = url.pathname.split('/').filter(Boolean);
    const first = parts[0] || '';
    const second = parts[1] || '';
    const looksLikeFile = /\.(php|m3u|m3u8|ts|xml)$/i.test(first);
    if (!looksLikeFile && first && second && !second.includes('.')) {
      user = first;
      pass = second;
    }
  }

  if (!user || !pass) {
    return {
      ok: false,
      error:
        'الرابط مفيهوش username و password. هات نفس اللينك اللي بتديه للمشتركين (اللي فيه get.php?username=...&password=...).',
    };
  }

  const dir = new URL('.', url);
  const base = `${dir.origin}${dir.pathname}`.replace(/\/+$/, '');

  return {
    ok: true,
    source: { base, user, pass, raw: text },
  };
}

/** لو مفيش رابط في اللوحة، بنستخدم متغيرات البيئة القديمة. */
function sourceFromEnv() {
  const base = String(process.env.XTREAM_BASE || '').trim().replace(/\/+$/, '');
  const user = String(process.env.XTREAM_USER || '').trim();
  const pass = String(process.env.XTREAM_PASS || '').trim();
  if (!base || !user || !pass) return null;
  return { base, user, pass, raw: '', fromEnv: true };
}

function isConfigured(source) {
  return Boolean(source && source.base && source.user && source.pass);
}

/* --------------------------------- النداء --------------------------------- */

function apiUrl(source, action, params) {
  const url = new URL(`${source.base}/player_api.php`);
  url.searchParams.set('username', source.user);
  url.searchParams.set('password', source.pass);
  if (action) url.searchParams.set('action', action);
  const extra = params || {};
  for (const key of Object.keys(extra)) {
    if (extra[key] == null) continue;
    url.searchParams.set(key, String(extra[key]));
  }
  return url.toString();
}

async function fetchJson(source, action, params) {
  if (!isConfigured(source)) {
    throw new Error('إعدادات سيرفر سبايدر ناقصة');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const startedAt = Date.now();

  try {
    const response = await fetch(apiUrl(source, action, params), {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        accept: 'application/json',
        'user-agent': 'SPIDER-TV-Feed/2.0',
      },
    });

    if (!response.ok) {
      throw new Error(`سيرفر سبايدر رجّع ${response.status} على ${action}`);
    }

    const text = await response.text();
    if (!text.trim()) {
      throw new Error(`سيرفر سبايدر رجّع رد فاضي على ${action}`);
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      throw new Error(`رد ${action} مش JSON سليم (${text.length} حرف)`);
    }

    return { data, ms: Date.now() - startedAt, bytes: text.length };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(`سيرفر سبايدر ماردش على ${action} في ${TIMEOUT_MS / 1000} ثانية`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * اختبار سريع للرابط: بينادي player_api.php من غير action وبيرجّع بيانات الحساب.
 * مهلة قصيرة (٦ ثواني) عشان يخلص جوه وقت فانكشن Netlify.
 */
async function testConnection(source, timeoutMs) {
  if (!isConfigured(source)) return { ok: false, error: 'الرابط مفيهوش username و password' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(2000, Number(timeoutMs) || 6000));
  try {
    const response = await fetch(apiUrl(source, null, null), {
      signal: controller.signal,
      redirect: 'follow',
      headers: { accept: 'application/json', 'user-agent': 'SPIDER-TV-Feed/2.0' },
    });
    if (!response.ok) return { ok: false, error: `السيرفر رجّع ${response.status}` };
    const text = await response.text();
    if (!text.trim()) return { ok: false, error: 'السيرفر رجّع رد فاضي' };
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      return { ok: false, error: 'الرد مش JSON — يمكن الرابط مش بتاع سيرفر Xtream' };
    }
    const info = data && data.user_info ? data.user_info : null;
    if (info && String(info.auth) === '0') {
      return { ok: false, error: 'اليوزر أو الباسورد غلط على السيرفر' };
    }
    return {
      ok: true,
      status: info && info.status ? String(info.status) : '',
      expires: info && info.exp_date ? String(info.exp_date) : '',
      server: data && data.server_info && data.server_info.url ? String(data.server_info.url) : '',
    };
  } catch (err) {
    if (err && err.name === 'AbortError') return { ok: false, error: 'السيرفر ماردش في ٦ ثواني' };
    return { ok: false, error: err && err.message ? err.message : 'فشل الاتصال' };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------- القوائم ------------------------------- */

async function getSeries(source) {
  const { data } = await fetchJson(source, 'get_series');
  return Array.isArray(data) ? data : [];
}

async function getSeriesCategories(source) {
  const { data } = await fetchJson(source, 'get_series_categories');
  return Array.isArray(data) ? data : [];
}

async function getVodStreams(source) {
  const { data } = await fetchJson(source, 'get_vod_streams');
  return Array.isArray(data) ? data : [];
}

async function getVodCategories(source) {
  const { data } = await fetchJson(source, 'get_vod_categories');
  return Array.isArray(data) ? data : [];
}

/** تفاصيل مسلسل واحد: { info, episodes }. */
async function getSeriesInfo(source, seriesId) {
  const { data } = await fetchJson(source, 'get_series_info', { series_id: seriesId });
  if (!data || typeof data !== 'object') return { info: null, episodes: [] };
  return { info: data.info || null, episodes: flattenEpisodes(data.episodes) };
}

/** تفاصيل فلم واحد: { info, movieData }. النوع والقصة والدولة بييجوا من هنا. */
async function getVodInfo(source, vodId) {
  const { data } = await fetchJson(source, 'get_vod_info', { vod_id: vodId });
  if (!data || typeof data !== 'object') return { info: null, movieData: null };
  return { info: data.info || null, movieData: data.movie_data || null };
}

/** تحويل object الحلقات (مفاتيح = رقم الموسم) لقائمة مسطّحة. */
function flattenEpisodes(rawEpisodes) {
  const out = [];
  if (!rawEpisodes || typeof rawEpisodes !== 'object') return out;
  const seasons = Object.keys(rawEpisodes);
  for (const seasonKey of seasons) {
    const list = Array.isArray(rawEpisodes[seasonKey]) ? rawEpisodes[seasonKey] : [];
    for (const ep of list) {
      if (!ep || typeof ep !== 'object') continue;
      const season = toNumber(ep.season) || toNumber(seasonKey) || 0;
      const num = toNumber(ep.episode_num) || toNumber(ep.num) || 0;
      const info = ep.info && typeof ep.info === 'object' ? ep.info : {};
      out.push({
        season,
        num,
        title: String(ep.title || info.name || '').trim(),
        added: toNumber(ep.added) || toNumber(info.added) || 0,
        plot: String(info.plot || '').trim(),
        image: String(info.movie_image || info.cover_big || '').trim(),
      });
    }
  }
  out.sort((a, b) => a.season - b.season || a.num - b.num);
  return out;
}

/* ------------------------------- أدوات ------------------------------- */

function toNumber(value) {
  if (value == null || value === '') return 0;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function mapCategories(list) {
  const map = new Map();
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || item.category_id == null) continue;
    map.set(String(item.category_id), cleanCategoryName(item.category_name));
  }
  return map;
}

/** "AR SERIES| يعرض حاليا" => "AR SERIES · يعرض حاليا" */
function cleanCategoryName(name) {
  const raw = String(name == null ? '' : name)
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';
  const parts = raw
    .split('|')
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length ? parts.join(' · ') : raw;
}

const COUNTRY_KEYS = ['country', 'country_name', 'nationality', 'countries', 'origin', 'countryname'];
const GENRE_KEYS = ['genre', 'genres', 'category_name', 'kind'];

/**
 * بياخد أول قيمة موجودة من قايمة مفاتيح، مهما كان شكل اسم المفتاح
 * (السيرفرات بتختلف: country / Country / country_name...).
 */
function pickField(source, keys) {
  if (!source || typeof source !== 'object') return '';
  const wanted = keys.map((key) => key.toLowerCase());
  for (const rawKey of Object.keys(source)) {
    const key = String(rawKey).toLowerCase();
    if (!wanted.includes(key)) continue;
    const value = source[rawKey];
    if (Array.isArray(value)) {
      const joined = value.map((part) => String(part).trim()).filter(Boolean).join('، ');
      if (joined) return joined;
      continue;
    }
    if (value == null) continue;
    const text = String(value).replace(/\s+/g, ' ').trim();
    if (text) return text;
  }
  return '';
}

function pickCountry(obj) {
  return pickField(obj, COUNTRY_KEYS);
}

function pickGenre(obj) {
  return pickField(obj, GENRE_KEYS);
}

module.exports = {
  parseM3uSource,
  sourceFromEnv,
  isConfigured,
  apiUrl,
  testConnection,
  getSeries,
  getSeriesCategories,
  getVodStreams,
  getVodCategories,
  getSeriesInfo,
  getVodInfo,
  flattenEpisodes,
  mapCategories,
  cleanCategoryName,
  pickCountry,
  pickGenre,
  pickField,
  toNumber,
};
