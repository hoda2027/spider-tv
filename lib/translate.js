'use strict';

/**
 * ترجمة قصة العمل للعربي.
 *
 * لو القصة أصلها عربي، مش بنعمل أي حاجة (بنستخدمها زي ما هي).
 * لو مش عربي، بنترجمها عن طريق جوجل (المسار المجاني بدون مفتاح)،
 * ولو فشل بنجرب MyMemory.
 *
 * قاعدة مهمة: مش أي رد بنعتبره ترجمة.
 *  - جوجل بيرجع 429 كتير من IP السيرفرات، فبنعيد المحاولة مرتين قبل ما ننزل لمزود تاني.
 *  - MyMemory بيرجّع النص الإنجليزي زي ما هو أحيانًا، فبنفحص الناتج نفسه:
 *    لازم يكون فيه حروف عربية بنسبة معقولة، وميكونش هو نفس النص الأصلي.
 *  - أي ترجمة مرفوضة بتتحسب فشل، ومبتتحفظش في الكاش أبدًا.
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

// إعادة محاولة جوجل: المحاولة الأصلية + محاولتين، والفاصل بينهم.
const GOOGLE_ATTEMPTS = 3;
const RETRY_DELAY_MS = Math.max(0, Number(process.env.TRANSLATE_RETRY_MS) || 1500);

// جوجل بيرجع 429 كتير من IP السيرفرات. بعد 429 بنوقفه مدة بدل ما نضربه كل لفة.
const GOOGLE_BACKOFF_MS = Math.max(60000, Number(process.env.GOOGLE_BACKOFF_MS) || 30 * 60000);
let googleBlockedUntil = 0;

// لو حطيت إيميلك هنا، MyMemory بيدي حصة أكبر للطلبات.
const TRANSLATE_CONTACT = String(process.env.TRANSLATE_CONTACT || '').trim();

// حدود قبول الترجمة.
const MIN_ARABIC_SHARE = 0.2;
const MAX_INPUT_SIMILARITY = 0.95;

const ARABIC_CHARS = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g;
const ANY_LETTER = /[\p{L}]/gu;

/** نسبة الحروف العربية في النص. لو النص عربي أصلاً مش بنترجمه. */
function isArabic(text) {
  const value = String(text == null ? '' : text);
  const letters = value.match(ANY_LETTER);
  if (!letters || !letters.length) return true;
  const arabic = value.match(ARABIC_CHARS);
  const count = arabic ? arabic.length : 0;
  return count / letters.length >= 0.35;
}

/** نسبة الحروف العربية من كل الحروف في النص. */
function arabicShare(text) {
  const value = String(text == null ? '' : text);
  const letters = value.match(ANY_LETTER) || [];
  if (!letters.length) return 0;
  const arabic = value.match(ARABIC_CHARS) || [];
  return arabic.length / letters.length;
}

/** توحيد النص للمقارنة: حروف صغيرة، مسافات واحدة، وبدون علامات ترقيم. */
function normalizeForCompare(text) {
  return String(text == null ? '' : text)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.,،؛;:!?؟'"“”‘’()\[\]{}<>«»\-–—_/\\|*#]/g, '')
    .trim();
}

/** مسافة ليفنشتاين، بس محسوبة على نصوص قصيرة (القصص محدودة بطول 700 حرف). */
function levenshtein(a, b) {
  const left = String(a);
  const right = String(b);
  if (left === right) return 0;
  if (!left.length) return right.length;
  if (!right.length) return left.length;

  let previous = new Array(right.length + 1);
  let current = new Array(right.length + 1);
  for (let j = 0; j <= right.length; j += 1) previous[j] = j;

  for (let i = 1; i <= left.length; i += 1) {
    current[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  return previous[right.length];
}

/** نسبة التشابه بين نصين من 0 لـ 1. */
function similarity(a, b) {
  const left = String(a == null ? '' : a);
  const right = String(b == null ? '' : b);
  if (left === right) return 1;
  const longest = Math.max(left.length, right.length);
  if (!longest) return 1;
  // فرق الطول الكبير يعني تشابه ضعيف من غير ما نحسب كل حاجة.
  if (Math.min(left.length, right.length) / longest < 0.4) return 0;
  return 1 - levenshtein(left, right) / longest;
}

/**
 * هل الناتج ترجمة عربية حقيقية؟
 * { ok, text, reason }
 */
function validateTranslation(original, candidate) {
  const text = String(candidate == null ? '' : candidate)
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return { ok: false, reason: 'الترجمة رجعت فاضية' };

  const letters = text.match(ANY_LETTER) || [];
  const arabic = text.match(ARABIC_CHARS) || [];
  if (!arabic.length) return { ok: false, reason: 'الترجمة مفيهاش أي حرف عربي' };

  const share = arabic.length / (letters.length || 1);
  if (share < MIN_ARABIC_SHARE) {
    return { ok: false, reason: `نسبة العربي في الترجمة ضعيفة (${Math.round(share * 100)}%)` };
  }

  const same = similarity(normalizeForCompare(original), normalizeForCompare(text));
  if (same > MAX_INPUT_SIMILARITY) {
    return { ok: false, reason: 'الترجمة هي نفس النص الأصلي' };
  }

  return { ok: true, text };
}

function cacheKey(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

async function callGoogleOnce(text) {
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
    if (!response.ok) {
      const error = new Error(`جوجل رجّع ${response.status}`);
      error.status = response.status;
      error.retryable = response.status === 429 || response.status >= 500;
      throw error;
    }
    const data = await response.json();
    const parts = Array.isArray(data) && Array.isArray(data[0]) ? data[0] : [];
    const text2 = parts.map((part) => (Array.isArray(part) ? String(part[0] || '') : '')).join('').trim();
    if (!text2) throw new Error('رد جوجل فاضي');
    return text2;
  } finally {
    clearTimeout(timer);
  }
}

/** جوجل مع إعادة محاولة مرتين على 429 و 5xx. */
async function callGoogle(text) {
  // جوجل موقوف مؤقتًا بعد 429: بنروح على MyMemory على طول بدل ما نضربه من جديد.
  if (Date.now() < googleBlockedUntil) {
    const minutes = Math.max(1, Math.ceil((googleBlockedUntil - Date.now()) / 60000));
    const skipped = new Error(`جوجل موقوف مؤقتًا ${minutes} دقيقة بعد 429`);
    skipped.skipped = true;
    throw skipped;
  }
  let lastError = null;
  for (let attempt = 1; attempt <= GOOGLE_ATTEMPTS; attempt += 1) {
    try {
      return await callGoogleOnce(text);
    } catch (err) {
      lastError = err;
      // 429 = وقف جوجل مدة، مفيش فايدة من إعادة المحاولة على طول.
      if (err && err.status === 429) {
        googleBlockedUntil = Date.now() + GOOGLE_BACKOFF_MS;
        console.warn(
          `[SPIDER TV translate] جوجل رجّع 429 — هنوقف جوجل ${Math.round(GOOGLE_BACKOFF_MS / 60000)} دقيقة ونستخدم MyMemory.`
        );
        break;
      }
      const retryable = err && err.retryable;
      if (!retryable || attempt === GOOGLE_ATTEMPTS) break;
      console.warn(`[SPIDER TV translate] جوجل: ${err.message} — محاولة ${attempt + 1} بعد ${Math.round(RETRY_DELAY_MS / 1000)} ثانية`);
      await sleep(RETRY_DELAY_MS);
    }
  }
  throw lastError || new Error('جوجل فشل');
}

async function callMyMemory(text) {
  const url = new URL(`${MYMEMORY_BASE}/get`);
  url.searchParams.set('q', text);
  url.searchParams.set('langpair', 'en|ar');
  // لو فيه إيميل للتواصل، MyMemory بيدي حصة أكبر.
  if (TRANSLATE_CONTACT) url.searchParams.set('de', TRANSLATE_CONTACT);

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
 * { ok, story, translated, cached, provider, error }
 *
 * لو الترجمة فشلت أو الناتج مش عربي سليم: ok = false.
 * ساعتها البوست بيتأجل (مش بيتنشر بالإنجليزي) والباقي بيتجرب في الفحص اللي بعده.
 */
async function toArabic(story) {
  const original = String(story == null ? '' : story)
    .replace(/\s+/g, ' ')
    .trim();
  if (!original) return { ok: true, story: '', translated: false, cached: false, provider: null };
  if (isArabic(original)) return { ok: true, story: original, translated: false, cached: false, provider: null };

  const key = cacheKey(original);
  const cache = await readCache();
  const cached = cache[key];
  if (cached && cached.ar) {
    // حتى الكاش بيتفحص: ممكن يكون فيه ترجمة قديمة اتخزنت غلط.
    const check = validateTranslation(original, cached.ar);
    if (check.ok) {
      return { ok: true, story: check.text, translated: true, cached: true, provider: cached.provider || 'cache' };
    }
    console.warn(`[SPIDER TV translate] ترجمة محفوظة مرفوضة (${check.reason}) — هتترجم من جديد.`);
  }

  const problems = [];
  let translatedText = '';
  let provider = null;

  try {
    const candidate = await callGoogle(original);
    const check = validateTranslation(original, candidate);
    if (check.ok) {
      translatedText = check.text;
      provider = 'google';
    } else {
      problems.push(`جوجل: ${check.reason}`);
      console.warn(`[SPIDER TV translate] ترجمة جوجل مرفوضة: ${check.reason}`);
    }
  } catch (err) {
    // رسالة الخطأ نفسها بتقول جوجل، فمش محتاجة تكرار.
    problems.push(`${err && err.message ? err.message : 'جوجل فشل'}`);
    console.error('[SPIDER TV translate] جوجل فشل:', err && err.message);
  }

  if (!translatedText) {
    try {
      const candidate = await callMyMemory(original);
      const check = validateTranslation(original, candidate);
      if (check.ok) {
        translatedText = check.text;
        provider = 'mymemory';
      } else {
        problems.push(`MyMemory: ${check.reason}`);
        console.warn(`[SPIDER TV translate] ترجمة MyMemory مرفوضة: ${check.reason}`);
      }
    } catch (err) {
      problems.push(`${err && err.message ? err.message : 'MyMemory فشل'}`);
      console.error('[SPIDER TV translate] MyMemory فشل:', err && err.message);
    }
  }

  if (!translatedText) {
    return {
      ok: false,
      story: original,
      translated: false,
      cached: false,
      provider: null,
      error: problems.join(' / ') || 'مفيش ترجمة عربية سليمة',
    };
  }

  cache[key] = { ar: translatedText, provider, at: new Date().toISOString() };
  await writeCache(cache);
  return { ok: true, story: translatedText, translated: true, cached: false, provider };
}

/** حالة الترجمة دلوقتي — عشان اللوحة تعرضها في ملخص آخر فحص. */
function status() {
  const blocked = Date.now() < googleBlockedUntil;
  return {
    googleBlocked: blocked,
    googleBlockedUntil: blocked ? new Date(googleBlockedUntil).toISOString() : null,
    backoffMinutes: Math.round(GOOGLE_BACKOFF_MS / 60000),
  };
}

module.exports = {
  status,
  isArabic,
  arabicShare,
  normalizeForCompare,
  similarity,
  validateTranslation,
  toArabic,
  cacheKey,
  readCache,
};
