'use strict';

/**
 * ترجمة قصة العمل للعربي.
 *
 * لو القصة أصلها عربي، مش بنعمل أي حاجة (بنستخدمها زي ما هي).
 * لو مش عربي، بنترجمها عن طريق جوجل (المسار المجاني بدون مفتاح)،
 * ولو فشل بنجرب MyMemory.
 *
 * كل قصة بتترجم مرة واحدة بس، والترجمة بتتحفظ في ملف JSON على القرص الدائم،
 * فأي فحص بعده بيستخدم الترجمة المحفوظة من غير أي نداء جديد.
 */

const crypto = require('crypto');
const { getStore } = require('./blobs');

const STORE_NAME = 'spider-tv-feed';
const CACHE_KEY = 'translations';
const CACHE_MAX = 800;

const GOOGLE_BASE = String(process.env.TRANSLATE_API_BASE || 'https://translate.googleapis.com').replace(/\/+$/, '');
const MYMEMORY_BASE = String(process.env.MYMEMORY_API_BASE || 'https://api.mymemory.translated.net').replace(/\/+$/, '');
const TIMEOUT_MS = 9000;

/** نسبة الحروف العربية في النص. لو النص عربي أصلاً مش بنترجمه. */
function isArabic(text) {
  const value = String(text == null ? '' : text);
  const letters = value.match(/[\p{L}]/gu);
  if (!letters || !letters.length) return true;
  const arabic = value.match(/[\u0600-\u06FF\u0750-\u077F]/g);
  const count = arabic ? arabic.length : 0;
  return count / letters.length >= 0.35;
}

function cacheKey(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex');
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
    console.error('[SPIDER TV translate] مقدرتش أحفظ الترجمة:', err && err.message);
  }
}

async function callGoogle(text) {
  const url = new URL(`${GOOGLE_BASE}/translate_a/single`);
  url.searchParams.set('client', 'gtx');
  url.searchParams.set('sl', 'auto');
  url.searchParams.set('tl', 'ar');
  url.searchParams.set('dt', 't');
  url.searchParams.set('q', text);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url.toString(), {
      signal: controller.signal,
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; SPIDER-TV/2.0)', accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`جوجل رجّع ${response.status}`);
    const data = await response.json();
    const parts = Array.isArray(data) && Array.isArray(data[0]) ? data[0] : [];
    const text2 = parts.map((part) => (Array.isArray(part) ? String(part[0] || '') : '')).join('').trim();
    if (!text2) throw new Error('رد جوجل فاضي');
    return text2;
  } finally {
    clearTimeout(timer);
  }
}

async function callMyMemory(text) {
  const url = new URL(`${MYMEMORY_BASE}/get`);
  url.searchParams.set('q', text);
  url.searchParams.set('langpair', 'en|ar');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url.toString(), {
      signal: controller.signal,
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; SPIDER-TV/2.0)', accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`MyMemory رجّع ${response.status}`);
    const data = await response.json();
    const translated = data && data.responseData && data.responseData.translatedText;
    const text2 = String(translated || '').trim();
    if (!text2) throw new Error('رد MyMemory فاضي');
    return text2;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * بيرجّع القصة بالعربي.
 * { story, translated, cached, provider, error }
 * لو الترجمة فشلت، بيرجّع القصة الأصلية زي ما هي (البوست ينزل عادي).
 */
async function toArabic(story) {
  const original = String(story == null ? '' : story)
    .replace(/\s+/g, ' ')
    .trim();
  if (!original) return { story: '', translated: false, cached: false, provider: null };
  if (isArabic(original)) return { story: original, translated: false, cached: false, provider: null };

  const key = cacheKey(original);
  const cache = await readCache();
  if (cache[key] && cache[key].ar) {
    return { story: cache[key].ar, translated: true, cached: true, provider: cache[key].provider || 'cache' };
  }

  let translatedText = '';
  let provider = null;
  try {
    translatedText = await callGoogle(original);
    provider = 'google';
  } catch (err) {
    console.error('[SPIDER TV translate] جوجل فشل:', err && err.message);
    try {
      translatedText = await callMyMemory(original);
      provider = 'mymemory';
    } catch (err2) {
      console.error('[SPIDER TV translate] MyMemory فشل:', err2 && err2.message);
      return {
        story: original,
        translated: false,
        cached: false,
        provider: null,
        error: `الترجمة فشلت: ${err2 && err2.message ? err2.message : 'خطأ غير معروف'}`,
      };
    }
  }

  cache[key] = { ar: translatedText, provider, at: new Date().toISOString() };
  await writeCache(cache);
  return { story: translatedText, translated: true, cached: false, provider };
}

module.exports = { isArabic, toArabic, cacheKey, readCache };
