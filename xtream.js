'use strict';

/**
 * الاتصال بسيرفر سبايدر (Xtream Codes).
 * كل الإعدادات من متغيرات البيئة فقط:
 *   XTREAM_BASE  = http://sokd.top
 *   XTREAM_USER  = اسم المستخدم
 *   XTREAM_PASS  = الباسورد
 * مفيش أي باسورد مكتوب في الكود.
 */

const BASE = String(process.env.XTREAM_BASE || '').trim().replace(/\/+$/, '');
const USER = String(process.env.XTREAM_USER || '').trim();
const PASS = String(process.env.XTREAM_PASS || '').trim();
const TIMEOUT_MS = Number(process.env.XTREAM_TIMEOUT_MS) || 25000;

function isConfigured() {
  return Boolean(BASE && USER && PASS);
}

function missingVars() {
  const missing = [];
  if (!BASE) missing.push('XTREAM_BASE');
  if (!USER) missing.push('XTREAM_USER');
  if (!PASS) missing.push('XTREAM_PASS');
  return missing;
}

function apiUrl(action, params) {
  const url = new URL(`${BASE}/player_api.php`);
  url.searchParams.set('username', USER);
  url.searchParams.set('password', PASS);
  if (action) url.searchParams.set('action', action);
  const extra = params || {};
  for (const key of Object.keys(extra)) {
    if (extra[key] == null) continue;
    url.searchParams.set(key, String(extra[key]));
  }
  return url.toString();
}

/** بينادي player_api.php ويرجّع JSON مع تفاصيل بسيطة عن الوقت والحجم. */
async function fetchJson(action, params) {
  if (!isConfigured()) {
    throw new Error(`إعدادات سيرفر سبايدر ناقصة: ${missingVars().join(', ')}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const startedAt = Date.now();

  try {
    const response = await fetch(apiUrl(action, params), {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        accept: 'application/json',
        'user-agent': 'SPIDER-TV-Feed/1.0',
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

/* ------------------------------- القوائم ------------------------------- */

async function getSeries() {
  const { data } = await fetchJson('get_series');
  return Array.isArray(data) ? data : [];
}

async function getSeriesCategories() {
  const { data } = await fetchJson('get_series_categories');
  return Array.isArray(data) ? data : [];
}

async function getVodStreams() {
  const { data } = await fetchJson('get_vod_streams');
  return Array.isArray(data) ? data : [];
}

async function getVodCategories() {
  const { data } = await fetchJson('get_vod_categories');
  return Array.isArray(data) ? data : [];
}

/** تفاصيل مسلسل واحد: بيرجّع { info, episodes } زي ما السيرفر بيرجّعهم. */
async function getSeriesInfo(seriesId) {
  const { data } = await fetchJson('get_series_info', { series_id: seriesId });
  if (!data || typeof data !== 'object') return { info: null, episodes: [] };
  return { info: data.info || null, episodes: flattenEpisodes(data.episodes) };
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

module.exports = {
  isConfigured,
  missingVars,
  apiUrl,
  getSeries,
  getSeriesCategories,
  getVodStreams,
  getVodCategories,
  getSeriesInfo,
  flattenEpisodes,
  mapCategories,
  cleanCategoryName,
  toNumber,
};
