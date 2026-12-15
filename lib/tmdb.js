'use strict';

/**
 * بيانات العمل من TMDB: بوستر بجودة عالية + معلومات (سنة، تقييم، أنواع، قصة عربية).
 *
 * قواعد مهمة:
 *  - مفتاح TMDB_API_KEY من متغيرات البيئة. لو مش موجود، الدالة بترجّع null فورًا
 *    والبوت بيكمل ببيانات سيرفر سبايدر زي ما هو.
 *  - أي فشل (شبكة، 404، مهلة، مفتاح غلط) بيرجّع null، ومابيوقفش أي بوست.
 *  - بنقبل النتيجة بس لو الاسم مطابق بدرجة معقولة، عشان مانجيبش بوستر عمل تاني.
 *  - كل نتيجة (وكمان «مفيش نتيجة») بتتحفظ في الكاش، عشان منضربش TMDB كل فحص.
 */

const { getStore } = require('./blobs');

const API_BASE = (process.env.TMDB_API_BASE || 'https://api.themoviedb.org/3').replace(/\/+$/, '');
const IMAGE_BASE = (process.env.TMDB_IMAGE_BASE || 'https://image.tmdb.org/t/p').replace(/\/+$/, '');
const API_KEY = String(process.env.TMDB_API_KEY || '').trim();
const LANGUAGE = String(process.env.TMDB_LANGUAGE || 'ar').trim();
const POSTER_SIZE = String(process.env.TMDB_POSTER_SIZE || 'w780').trim();
// TMDB بيطلّع مفتاحين: API Key قصير، و Read Access Token طويل (JWT).
// بنقبل الاتنين: لو المفتاح شكله JWT بنبعته Authorization، غير كده بنبعته api_key.
const USE_BEARER = API_KEY.startsWith('eyJ');
const TIMEOUT_MS = Math.max(1500, Number(process.env.TMDB_TIMEOUT_MS) || 4500);

const STORE_NAME = 'spider-tv-feed';
const CACHE_KEY = 'tmdb';
const CACHE_MAX = 400;
const MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const GENRE_TTL_MS = 24 * 60 * 60 * 1000;

const genreCache = new Map();

function isConfigured() {
  return Boolean(API_KEY);
}

/** توحيد الاسم للمقارنة: حروف صغيرة، بدون علامات، وبدون كلمات ملهاش لازمة. */
function normalizeName(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/[\[\](){}«»"'“”‘’.,:;!?؟،\-–—_/\\|*#]/g, ' ')
    .replace(/\b(مترجم|مدبلج|الحلقه|الحلقة|كامل|hd|full|movie|series|film)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** اختيار أفضل نتيجة بحث، وبس لو الاسم قريب فعلاً. */
function pickBest(results, name) {
  const wanted = normalizeName(name);
  if (!wanted) return null;
  const scored = [];
  for (const item of Array.isArray(results) ? results : []) {
    if (!item) continue;
    const title = normalizeName(item.title || item.name || item.original_title || item.original_name);
    if (!title) continue;
    let score = 0;
    if (title === wanted) score = 3;
    else if (title.startsWith(wanted) || wanted.startsWith(title)) score = 2;
    else if (title.includes(wanted)) score = 1;
    if (!score) continue;
    scored.push({ item, score });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score || (b.item.popularity || 0) - (a.item.popularity || 0));
  return scored[0].item;
}

async function getJson(path, params) {
  if (!isConfigured()) return null;
  const url = new URL(`${API_BASE}${path}`);
  if (!USE_BEARER) url.searchParams.set('api_key', API_KEY);
  if (LANGUAGE) url.searchParams.set('language', LANGUAGE);
  const extra = params || {};
  for (const key of Object.keys(extra)) {
    const value = extra[key];
    if (value == null || value === '') continue;
    url.searchParams.set(key, String(value));
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const headers = { accept: 'application/json', 'user-agent': 'SPIDER-TV/2.0' };
    if (USE_BEARER) headers.authorization = `Bearer ${API_KEY}`;
    const response = await fetch(url.toString(), { signal: controller.signal, headers });
    if (!response.ok) throw new Error(`TMDB رجّع ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/** أسماء الأنواع بالعربي (نداء واحد لكل نوع، وبيتحفظ في الذاكرة). */
async function genreMap(kind) {
  const cached = genreCache.get(kind);
  if (cached && Date.now() - cached.at < GENRE_TTL_MS) return cached.map;
  try {
    const data = await getJson(kind === 'movie' ? '/genre/movie/list' : '/genre/tv/list');
    const map = new Map(((data && data.genres) || []).map((genre) => [genre.id, genre.name]));
    genreCache.set(kind, { at: Date.now(), map });
    return map;
  } catch (err) {
    console.warn('[SPIDER TV tmdb] أنواع العمل مش راجعة:', err && err.message);
    return new Map();
  }
}

async function readCache() {
  try {
    const raw = await getStore(STORE_NAME).get(CACHE_KEY, { type: 'json' });
    return raw && typeof raw === 'object' ? raw : {};
  } catch (err) {
    return {};
  }
}

async function writeCache(cache) {
  try {
    const keys = Object.keys(cache);
    if (keys.length > CACHE_MAX) {
      keys
        .sort((a, b) => String(cache[a].at || '').localeCompare(String(cache[b].at || '')))
        .slice(0, keys.length - CACHE_MAX)
        .forEach((key) => delete cache[key]);
    }
    await getStore(STORE_NAME).setJSON(CACHE_KEY, cache);
  } catch (err) {
    console.error('[SPIDER TV tmdb] مقدرتش أحفظ الكاش:', err && err.message);
  }
}

/**
 * بحث عن العمل.
 * kind: 'movie' أو 'series'
 * بيرجّع { tmdbId, title, year, rating, genres, overview, poster } أو null.
 */
async function lookup(kind, name, year) {
  if (!isConfigured()) return null;
  const type = kind === 'movie' ? 'movie' : 'tv';
  const wanted = normalizeName(name);
  if (!wanted) return null;

  const key = `${type}:${wanted}`;
  const cache = await readCache();
  const hit = cache[key];
  if (hit) {
    if (hit.result) return hit.result;
    const age = Date.now() - new Date(hit.at || 0).getTime();
    if (age < MISS_TTL_MS) return null;
  }

  let result = null;
  try {
    const data = await getJson(type === 'movie' ? '/search/movie' : '/search/tv', {
      query: name,
      include_adult: 'false',
      year: type === 'movie' ? year : '',
      first_air_date_year: type === 'movie' ? '' : year,
    });
    const best = pickBest((data && data.results) || [], name);
    if (best) {
      const map = await genreMap(type);
      const date = String(best.release_date || best.first_air_date || '');
      result = {
        tmdbId: best.id,
        title: String(best.title || best.name || ''),
        year: date ? date.slice(0, 4) : '',
        rating:
          typeof best.vote_average === 'number' && best.vote_average > 0
            ? Number(best.vote_average.toFixed(1))
            : null,
        genres: (best.genre_ids || []).map((id) => map.get(id)).filter(Boolean),
        overview: String(best.overview || '').trim(),
        poster: best.poster_path ? `${IMAGE_BASE}/${POSTER_SIZE}${best.poster_path}` : '',
      };
    }
  } catch (err) {
    // فشل شبكة أو مفتاح غلط: مش بنحفظ الفشل، عشان يتجرب تاني في الفحص اللي بعده.
    console.warn('[SPIDER TV tmdb] البحث فشل:', err && err.message);
    return null;
  }

  cache[key] = { at: new Date().toISOString(), result };
  await writeCache(cache);
  return result;
}

module.exports = { isConfigured, lookup, normalizeName, pickBest, API_BASE, IMAGE_BASE };
