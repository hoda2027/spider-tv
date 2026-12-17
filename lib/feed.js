'use strict';

/**
 * متابعة سيرفر سبايدر + النشر التلقائي على قناة تليجرام.
 *
 * الفكرة:
 *  - بنقرا قوائم المسلسلات والأفلام من السيرفر (الرابط اللي في لوحة التحكم).
 *  - بنقارن الحلقات اللي شفناها قبل كده بموجود دلوقتي، فبنعرف الحلقات الجديدة
 *    الحقيقية بس — أي تعديل في القصة أو الاسم أو الصورة مش بيعمل إعلان.
 *  - كل مسلسل أو فلم ليه إعلان واحد لكل حدث جديد، وبينزل بصورة العمل ونص الإعلان.
 *
 * قواعد مهمة:
 *  - أول تشغيل بيسجّل الوقت الحالي بس ومبينشرش أي حاجة قديمة.
 *  - الفحص بيحترم إعدادات اللوحة: وقف، المدة بين كل فحص، وعدد البوستات في الفحص.
 *  - كل تشغيل بينشر عدد محدود، والباقي بيتحفظ في طابور وبيتنشر في التشغيل اللي بعده.
 *  - أي خطأ بيتسجل ومش بيوقّع الموقع.
 */

const xtream = require('./xtream');
const telegram = require('./telegram');
const settingsLib = require('./settings');
const translate = require('./translate');
const tmdb = require('./tmdb');
const { buildCaption } = require('./caption');
const { getStore } = require('./blobs');

const STORE_NAME = 'spider-tv-feed';
const STATE_KEY = 'state';

const MAX_PENDING = 150;
const POSTED_MEMORY = 600;
// سقف أمان بس — الحد الفعلي بييجي من إعداد اللوحة (postsPerRun).
const SERIES_PER_RUN_MAX = 20;
// ميزانية الوقت لما محدش يبعتها: ١٥ ثانية أساسية + ٥ ثواني لكل بوست.
const BASE_BUDGET_MS = 15000;
const PER_POST_BUDGET_MS = 5000;
const INSPECT_QUEUE_MAX = 80;
const SERIES_SEEN_MAX = 2000;
const VOD_DONE_MAX = 3000;
const MAX_ATTEMPTS = 2;

// بعد كام محاولة ترجمة فاشلة ينزل البوست من غير سطر القصة بدل ما يفضل معلّق للأبد.
const MAX_TRANSLATE_ATTEMPTS = Math.max(1, Number(process.env.MAX_TRANSLATE_ATTEMPTS) || 3);
const STORY_LIMIT = 700;
// سماحية بسيطة في حساب المدة، عشان تأخير الجولة (دقيقة) ما يخليش الفحص يتخطى.
// نسبة من المدة اللي في اللوحة (١٠٪ بحد أقصى ٤٥ ثانية) — مش رقم ثابت بيغلب اللوحة.
const DUE_TOLERANCE_MS = 45 * 1000;
const DUE_TOLERANCE_RATIO = 0.1;

/* --------------------------------- الحالة --------------------------------- */

function emptyState() {
  return {
    version: 2,
    initialized: false,
    initializedAt: null,
    initEpoch: 0,
    seriesWatermark: 0,
    vodWatermark: 0,
    lmWatermark: 0,
    lmPending: [],
    seriesSeen: {},
    vodDone: {},
    vodSeen: {},
    pending: [],
    posted: [],
    translateFails: {},
    noStory: {},
    lastCheckAt: null,
    lastRunStartedAt: null,
    lastRun: null,
    totals: { posted: 0, runs: 0, errors: 0 },
  };
}

function normalizeState(raw) {
  const base = emptyState();
  if (!raw || typeof raw !== 'object') return base;

  const seen = {};
  if (raw.seriesSeen && typeof raw.seriesSeen === 'object') {
    for (const id of Object.keys(raw.seriesSeen)) {
      const seasons = raw.seriesSeen[id];
      if (!seasons || typeof seasons !== 'object') continue;
      const clean = {};
      for (const season of Object.keys(seasons)) {
        const max = xtream.toNumber(seasons[season]);
        if (max > 0) clean[String(season)] = max;
      }
      if (Object.keys(clean).length) seen[id] = clean;
    }
  }

  const vodDone = {};
  if (raw.vodDone && typeof raw.vodDone === 'object') {
    for (const id of Object.keys(raw.vodDone)) {
      vodDone[id] = xtream.toNumber(raw.vodDone[id]);
    }
  }

  return {
    version: 2,
    initialized: Boolean(raw.initialized),
    initializedAt: raw.initializedAt || null,
    initEpoch:
      xtream.toNumber(raw.initEpoch) ||
      (raw.initializedAt ? Math.floor(new Date(raw.initializedAt).getTime() / 1000) : 0),
    seriesWatermark: xtream.toNumber(raw.seriesWatermark),
    vodWatermark: xtream.toNumber(raw.vodWatermark),
    lmWatermark: xtream.toNumber(raw.lmWatermark),
    lmPending: Array.isArray(raw.lmPending) ? raw.lmPending.map(String).slice(0, INSPECT_QUEUE_MAX) : [],
    seriesSeen: seen,
    vodDone,
    vodSeen: raw.vodSeen && typeof raw.vodSeen === 'object' ? { ...raw.vodSeen } : {},
    pending: Array.isArray(raw.pending) ? raw.pending.filter((item) => item && item.key) : [],
    posted: Array.isArray(raw.posted) ? raw.posted.map(String) : [],
    translateFails:
      raw.translateFails && typeof raw.translateFails === 'object' ? { ...raw.translateFails } : {},
    noStory: raw.noStory && typeof raw.noStory === 'object' ? { ...raw.noStory } : {},
    lastCheckAt: raw.lastCheckAt || null,
    lastRunStartedAt: raw.lastRunStartedAt || null,
    lastRun: raw.lastRun && typeof raw.lastRun === 'object' ? raw.lastRun : null,
    totals: {
      posted: xtream.toNumber(raw.totals && raw.totals.posted),
      runs: xtream.toNumber(raw.totals && raw.totals.runs),
      errors: xtream.toNumber(raw.totals && raw.totals.errors),
    },
  };
}

/**
 * ترقية الحالة القديمة (النسخة ١) للنسخة الجديدة.
 *
 * المهم هنا: أول تشغيل بعد التحديث مينشرش أي حاجة قديمة. بنعتبر كل اللي موجود
 * على السيرفر دلوقتي «اتنشر خلاص»، والجديد بس هو اللي بعد لحظة التحديث.
 * الطابور القديم بيتفضّى لأن عناصره بشكل قديم ومش هتطلع بشكل صح.
 */
function migrateLegacy(state) {
  const nowSec = Math.floor(Date.now() / 1000);
  state.version = 2;
  state.initEpoch = nowSec;
  state.seriesWatermark = Math.max(state.seriesWatermark, nowSec);
  state.vodWatermark = Math.max(state.vodWatermark, nowSec);
  state.lmWatermark = Math.max(state.lmWatermark, nowSec);
  state.seriesSeen = {};
  state.vodDone = {};
  state.pending = [];
  state.lmPending = [];
  state.migratedAt = new Date().toISOString();
  console.log('[SPIDER TV feed] الحالة القديمة اتحدّثت — مفيش أي بوست قديم هينزل.');
  return state;
}

async function getState() {
  try {
    const raw = await getStore(STORE_NAME).get(STATE_KEY, { type: 'json' });
    const state = normalizeState(raw);
    if (raw && typeof raw === 'object' && Number(raw.version || 1) < 2) {
      return migrateLegacy(state);
    }
    return state;
  } catch (err) {
    console.error('[SPIDER TV feed] مقدرتش أقرا الحالة من التخزين:', err && err.message);
    return emptyState();
  }
}

async function saveState(state) {
  try {
    await getStore(STORE_NAME).setJSON(STATE_KEY, state);
    return true;
  } catch (err) {
    console.error('[SPIDER TV feed] مقدرتش أحفظ الحالة في التخزين:', err && err.message);
    return false;
  }
}

/* --------------------------------- أدوات --------------------------------- */

function absoluteUrl(value) {
  const text = String(value == null ? '' : value).trim();
  if (!/^https?:\/\//i.test(text)) return '';
  return text;
}

function maxOf(values) {
  let max = 0;
  for (const value of values) {
    if (value > max) max = value;
  }
  return max;
}

function trimStory(value) {
  return String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, STORY_LIMIT);
}

function dedupeByKey(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item || !item.key || seen.has(item.key)) continue;
    seen.add(item.key);
    out.push(item);
  }
  return out;
}

function markPosted(state, key) {
  if (!key) return;
  state.posted.push(key);
  if (state.posted.length > POSTED_MEMORY) {
    state.posted = state.posted.slice(-POSTED_MEMORY);
  }
}

function pruneSeriesSeen(state) {
  const ids = Object.keys(state.seriesSeen);
  if (ids.length <= SERIES_SEEN_MAX) return;
  // لو زاد العدد جداً، بنشيل الأقدم — مش مشكلة، بيتسجّل من جديد بهدوء.
  ids.slice(0, ids.length - SERIES_SEEN_MAX).forEach((id) => {
    delete state.seriesSeen[id];
  });
}

function pruneVodDone(state) {
  const ids = Object.keys(state.vodDone);
  if (ids.length <= VOD_DONE_MAX) return;
  ids
    .sort((a, b) => Number(state.vodDone[a]) - Number(state.vodDone[b]))
    .slice(0, ids.length - VOD_DONE_MAX)
    .forEach((id) => {
      delete state.vodDone[id];
    });
}

/* ------------------------------ إعدادات الفحص ------------------------------ */

function dueInfo(state, settings, nowMs) {
  const intervalMs = settings.intervalMinutes * 60 * 1000;
  const toleranceMs = Math.min(DUE_TOLERANCE_MS, intervalMs * DUE_TOLERANCE_RATIO);
  const last = state.lastRunStartedAt ? new Date(state.lastRunStartedAt).getTime() : 0;
  if (!last) return { due: true, nextDueAt: null, waitMinutes: 0 };
  const nextMs = last + intervalMs;
  const due = nowMs >= nextMs - toleranceMs;
  return {
    due,
    nextDueAt: new Date(nextMs).toISOString(),
    waitMinutes: due ? 0 : Math.max(1, Math.ceil((nextMs - nowMs) / 60000)),
  };
}

function resolveSource(settings) {
  if (settings && settings.m3uUrl) {
    const parsed = xtream.parseM3uSource(settings.m3uUrl);
    if (parsed.ok) return { source: parsed.source, error: '' };
    return { source: null, error: parsed.error };
  }
  const fromEnv = xtream.sourceFromEnv();
  if (fromEnv) return { source: fromEnv, error: '' };
  return { source: null, error: 'مفيش رابط m3u محفوظ. الصقه في لوحة التحكم واضغط حفظ.' };
}

/* ------------------------------ بناء العناصر ------------------------------ */

function seriesItemFrom(info, listItem) {
  return {
    name: String((info && info.name) || listItem.name || listItem.title || '').trim(),
    cover: absoluteUrl(
      (info && (info.cover || info.cover_big || info.movie_image)) ||
        listItem.cover ||
        listItem.stream_icon ||
        listItem.cover_big
    ),
    story: trimStory((info && info.plot) || listItem.plot || ''),
    country: xtream.pickCountry(info) || xtream.pickCountry(listItem),
    genre: xtream.pickGenre(info) || xtream.pickGenre(listItem),
  };
}

function categoryOf(listItem, categories) {
  if (!listItem || listItem.category_id == null) return '';
  return categories.get(String(listItem.category_id)) || '';
}

/* ------------------------------- النشر ------------------------------- */

const FATAL_TELEGRAM_ERRORS = [
  'chat not found',
  'not enough rights',
  'unauthorized',
  'bot was blocked',
  'chat_write_forbidden',
  'peer_id_invalid',
];

function isFatalTelegramError(message) {
  const text = String(message || '').toLowerCase();
  return FATAL_TELEGRAM_ERRORS.some((needle) => text.includes(needle));
}

/* ------------------------------ كارت الإعلان ------------------------------ */

// الشعار اللي تحت اللوجو على الكارت.
const CARD_SLOGAN = 'أسرع تحديثات في مصر';

let cardLib = null;
let cardTried = false;

/**
 * تحميل مكتبة الكارت عند أول استخدام بس.
 * لو @napi-rs/canvas مش متسطّبة على السيرفر، البوت بيكمل عادي بالبوستر القديم.
 */
function loadCard() {
  if (cardTried) return cardLib;
  cardTried = true;
  try {
    cardLib = require('./card');
  } catch (err) {
    console.warn('[SPIDER TV feed] مكتبة الكارت مش متاحة، البوستات هتنزل بالبوستر العادي:', err && err.message);
    cardLib = null;
  }
  return cardLib;
}

/** رقم الحلقة اللي بيتكتب على الكارت: 13 أو 11 - 13. */
function cardEpisode(item) {
  const from = Number(item && item.episodeFrom) || 0;
  const to = Number(item && item.episodeTo) || 0;
  if (from > 0 && to > from) return `${from} - ${to}`;
  if (to > 0) return String(to);
  if (from > 0) return String(from);
  return '';
}

/** اسم الموقع اللي بيتكتب في شريط الكارت السفلي. */
function siteHost() {
  const clean = (value) => String(value || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  return clean(process.env.PUBLIC_URL) || clean(process.env.RAILWAY_PUBLIC_DOMAIN) ||
    'spider-tv-updates-production.up.railway.app';
}

/** بحث TMDB. أي مشكلة بترجّع null، والبوت بيكمل ببيانات سيرفر سبايدر. */
async function tmdbLookup(item) {
  if (!tmdb.isConfigured()) return null;
  try {
    return await tmdb.lookup(item.kind, item.name, '');
  } catch (err) {
    console.warn('[SPIDER TV feed] TMDB فشل، هنكمل ببيانات السيرفر:', err && err.message);
    return null;
  }
}

async function postItem(item, channel, settings, options) {
  const dropStory = Boolean(options && options.dropStory);
  // TMDB: بوستر أحسن + قصة/أنواع أوضح. لو مفيش نتيجة، بنستخدم بيانات السيرفر زي ما هي.
  const tmdbData = await tmdbLookup(item);
  const poster = (tmdbData && tmdbData.poster) || item.cover;
  const story = (tmdbData && tmdbData.overview) || item.story;
  const tmdbGenres = tmdbData && Array.isArray(tmdbData.genres) ? tmdbData.genres.join('، ') : '';
  const genre = tmdbGenres || item.genre;

  // بعد ٣ محاولات فاشلة، البوست بينزل من غير سطر القصة خالص — مش بترجمة وحشة.
  const ar = dropStory
    ? { ok: true, story: '', translated: false, cached: false, provider: null }
    : await translate.toArabic(story);

  // مفيش ترجمة عربية سليمة: البوست بيتأجل للفحص اللي بعده، ومش بينزل بالإنجليزي أبدًا.
  if (!ar.ok) {
    return { ok: false, deferred: true, error: ar.error || 'مفيش ترجمة عربية سليمة' };
  }

  const caption = buildCaption({
    kind: item.kind,
    name: item.name,
    episodeFrom: item.episodeFrom,
    episodeTo: item.episodeTo,
    season: item.season,
    country: item.country,
    category: item.category,
    genre,
    story: ar.story,
  });

  const meta = {
    noStory: dropStory,
    translated: Boolean(ar.translated),
    cached: Boolean(ar.cached),
    provider: ar.provider || null,
    tmdb: Boolean(tmdbData),
    posterFrom: tmdbData && tmdbData.poster ? 'tmdb' : item.cover ? 'server' : 'none',
    caption,
  };

  // كارت الإعلان: بيتولّد من بيانات العمل نفسه. أي فشل هنا بيرجّعنا للبوستر العادي.
  let cardError = '';
  const cardOn = !settings || settings.cardEnabled !== false;
  if (poster && cardOn) {
    const lib = loadCard();
    if (lib) {
      try {
        const buffer = await lib.render({
          posterUrl: poster,
          title: item.name,
          year: (tmdbData && tmdbData.year) || '',
          genre,
          category: item.category || '',
          episode: item.kind === 'series' ? cardEpisode(item) : '',
          season: item.kind === 'series' ? item.season : '',
          rating: tmdbData && tmdbData.rating ? String(tmdbData.rating) : '',
          story: ar.story,
          channel,
          slogan: CARD_SLOGAN,
          siteUrl: siteHost(),
        });
        const sent = await telegram.sendPhotoFile(buffer, 'spider-tv.jpg', caption, channel);
        if (sent.ok) return { ok: true, messageId: sent.messageId, via: 'card', ...meta };
        if (isFatalTelegramError(sent.error)) return { ok: false, error: sent.error, ...meta };
        cardError = sent.error;
        console.warn(`[SPIDER TV feed] الكارت مش اترفع، هننزل البوستر العادي: ${sent.error}`);
      } catch (err) {
        cardError = err && err.message ? err.message : String(err);
        console.warn(`[SPIDER TV feed] توليد الكارت فشل، هننزل البوستر العادي: ${cardError}`);
      }
    }
  }

  if (poster) {
    const photo = await telegram.sendPhoto(poster, caption, channel);
    if (photo.ok) {
      return { ok: true, messageId: photo.messageId, via: 'photo', ...(cardError ? { cardError } : {}), ...meta };
    }
    if (isFatalTelegramError(photo.error)) return { ok: false, error: photo.error, ...meta };
    const text = await telegram.sendMessage(caption, channel);
    if (text.ok) return { ok: true, messageId: text.messageId, via: 'text', note: photo.error, ...meta };
    return { ok: false, error: `${photo.error} / ${text.error}`, ...meta };
  }

  const text = await telegram.sendMessage(caption, channel);
  if (text.ok) return { ok: true, messageId: text.messageId, via: 'text', ...meta };
  return { ok: false, error: text.error, ...meta };
}

/* ------------------------------- التشغيل ------------------------------- */

async function finish(state, report, startedAt) {
  report.ms = Date.now() - startedAt;
  report.pendingAfter = Array.isArray(state.pending) ? state.pending.length : 0;
  report.postedCount = report.posted.filter((entry) => entry.ok).length;

  state.lastCheckAt = report.at;
  state.lastRunStartedAt = report.at;
  state.lastRun = {
    at: report.at,
    trigger: report.trigger,
    ok: report.ok,
    firstRun: Boolean(report.firstRun),
    postedCount: report.postedCount,
    posted: report.posted.slice(0, 10),
    errors: report.errors.slice(0, 5),
    warnings: report.warnings.slice(0, 5),
    deferred: (report.deferred || []).slice(0, 5),
    pending: report.pendingAfter,
    ms: report.ms,
  };
  state.totals.runs += 1;
  if (report.errors.length) state.totals.errors += 1;

  pruneSeriesSeen(state);
  pruneVodDone(state);
  await saveState(state);
  return report;
}

/**
 * الفحص نفسه. بينادي من المؤقت الداخلي (لما مدة اللوحة تحل) ومن زرار "افحص دلوقتي".
 * options: { trigger, maxPosts, budgetMs }
 *
 * الفحص المجدول بيحترم إعدادات اللوحة (وقف / مدة / عدد البوستات).
 * الفحص اليدوي بيتخطى الوقف والمدة، لأنه انت اللي داس بنفسك.
 */
/**
 * حدود الفحص الواحد: كام بوست ينزل، وكام مسلسل يتفحص، وكام وقت معانا.
 *
 * عدد المسلسلات اللي بتتفحص بيتبع عدد البوستات اللي في اللوحة، لأن كل مسلسل
 * بيدي بوست واحد على الأكثر. يعني لو اللوحة على ٨، البوت بيفحص ٨ مسلسلات
 * وينشر لحد ٨ بوستات في الفحص الواحد.
 */
function planLimits(settings, options) {
  const opts = options || {};
  const postsPerRun = Math.max(1, Number(settings && settings.postsPerRun) || 5);
  // زرار «افحص دلوقتي» بيحترم نفس الرقم اللي في اللوحة، مش رقم مخفي.
  const maxPosts = Math.max(1, Math.min(10, Number(opts.maxPosts) || postsPerRun));
  const seriesPerRun = Math.max(1, Math.min(SERIES_PER_RUN_MAX, maxPosts));
  const budgetMs = Math.max(
    2000,
    Number(opts.budgetMs) || BASE_BUDGET_MS + PER_POST_BUDGET_MS * postsPerRun
  );
  return { maxPosts, seriesPerRun, budgetMs };
}

async function runCheck(options = {}) {
  const startedAt = Date.now();
  const trigger = String(options.trigger || 'schedule');
  const manual = trigger === 'manual';

  const settings = await settingsLib.getSettings();
  const plan = planLimits(settings, { ...options, trigger });
  const budgetMs = plan.budgetMs;
  const deadline = startedAt + budgetMs;
  const state = await getState();

  const report = {
    at: new Date().toISOString(),
    trigger,
    ok: false,
    skipped: null,
    firstRun: false,
    posted: [],
    postedCount: 0,
    deferred: [],
    pendingBefore: Array.isArray(state.pending) ? state.pending.length : 0,
    pendingAfter: 0,
    inspected: 0,
    errors: [],
    warnings: [],
    ms: 0,
    settings: {
      intervalMinutes: settings.intervalMinutes,
      postsPerRun: settings.postsPerRun,
      seriesPerRun: plan.seriesPerRun,
      paused: settings.paused,
    },
  };

  const maxPosts = plan.maxPosts;

  /* --------------------- ١) الوقف اليدوي والمدة بين الفحوصات --------------------- */
  if (!manual) {
    if (settings.paused) {
      report.skipped = 'paused';
      report.ok = true;
      report.warnings.push('الفحص واقف من لوحة التحكم. مش هيحصل أي فحص لحد ما تشغله تاني.');
      return report;
    }
    const due = dueInfo(state, settings, startedAt);
    if (!due.due) {
      report.skipped = 'not-due';
      report.ok = true;
      report.nextDueAt = due.nextDueAt;
      report.waitMinutes = due.waitMinutes;
      return report;
    }
  }

  /* ------------------------------ ٢) المصدر ------------------------------ */
  const { source, error: sourceError } = resolveSource(settings);
  if (!source) {
    report.errors.push(sourceError);
    await finish(state, report, startedAt);
    return report;
  }

  if (!telegram.isConfigured()) {
    report.errors.push(`إعدادات تليجرام ناقصة: ${telegram.missingVars().join(', ')}`);
    await finish(state, report, startedAt);
    return report;
  }

  // القناة: اللي في اللوحة، وإلا TELEGRAM_CHANNEL_ID، وإلا @SPIDERM2026.
  const channel = settingsLib.resolveChannel(settings);
  if (!channel) {
    report.errors.push('مفيش قناة تليجرام محددة. اكتب اسم القناة في لوحة التحكم.');
    await finish(state, report, startedAt);
    return report;
  }

  /* --------------------------- ٣) قراءة السيرفر --------------------------- */
  const [seriesRes, vodRes, seriesCatsRes, vodCatsRes] = await Promise.allSettled([
    xtream.getSeries(source),
    xtream.getVodStreams(source),
    xtream.getSeriesCategories(source),
    xtream.getVodCategories(source),
  ]);

  const settle = (result, label) => {
    if (result.status === 'fulfilled') return result.value;
    const reason = result.reason && result.reason.message ? result.reason.message : String(result.reason);
    console.error(`[SPIDER TV feed] فشل قراءة ${label}:`, reason);
    report.errors.push(`فشل قراءة ${label}: ${reason}`);
    return [];
  };

  const series = settle(seriesRes, 'قائمة المسلسلات');
  const vod = settle(vodRes, 'قائمة الأفلام');
  const seriesCategories = xtream.mapCategories(settle(seriesCatsRes, 'أقسام المسلسلات'));
  const vodCategories = xtream.mapCategories(settle(vodCatsRes, 'أقسام الأفلام'));

  if (!series.length && !vod.length) {
    report.errors.push('مفيش أي قائمة رجعت من سيرفر سبايدر، الفحص اتلغى من غير ما يتغيّر أي حاجة.');
    await finish(state, report, startedAt);
    return report;
  }

  const nowSec = Math.floor(Date.now() / 1000);

  /* ------------------------- ٤) أول تشغيل: تسجيل بس ------------------------- */
  if (!state.initialized) {
    state.initialized = true;
    state.initializedAt = new Date().toISOString();
    state.initEpoch = nowSec;
    state.seriesWatermark = Math.max(nowSec, maxOf(series.map((item) => xtream.toNumber(item.added))));
    state.vodWatermark = Math.max(nowSec, maxOf(vod.map((item) => xtream.toNumber(item.added))));
    state.lmWatermark = Math.max(nowSec, maxOf(series.map((item) => xtream.toNumber(item.last_modified))));
    state.pending = [];
    state.lmPending = [];
    report.firstRun = true;
    report.ok = true;
    report.warnings.push('أول تشغيل: سجّلنا وقت البداية ومفيش أي بوست قديم اتنشر.');
    console.log(`[SPIDER TV feed] أول تشغيل — مسلسلات: ${series.length}، أفلام: ${vod.length}. مفيش بوستات.`);
    await finish(state, report, startedAt);
    return report;
  }

  const postedSet = new Set(state.posted);
  const candidates = [];
  const seriesById = new Map(series.map((item) => [String(item.series_id), item]));

  /* ------------------- ٥) المسلسلات اللي محتاجة نظرة ------------------- */
  const needsLook = series
    .filter((item) => {
      const id = String(item.series_id);
      if (!id) return false;
      const modified = xtream.toNumber(item.last_modified);
      const added = xtream.toNumber(item.added);
      // مسلسل شفناه قبل كده: بنبص عليه بس لما last_modified يتحرك.
      // مسلسل جديد خالص: بنبص عليه مرة واحدة عشان نسجّله.
      if (state.seriesSeen[id]) return modified > state.lmWatermark;
      return modified > state.lmWatermark || added > state.seriesWatermark;
    })
    .sort(
      (a, b) =>
        Math.max(xtream.toNumber(b.last_modified), xtream.toNumber(b.added)) -
        Math.max(xtream.toNumber(a.last_modified), xtream.toNumber(a.added))
    )
    .map((item) => String(item.series_id));

  const inspectQueue = [];
  const queuedIds = new Set();
  for (const id of [...state.lmPending, ...needsLook]) {
    if (!id || queuedIds.has(id)) continue;
    queuedIds.add(id);
    inspectQueue.push(id);
    if (inspectQueue.length >= INSPECT_QUEUE_MAX) break;
  }

  const batch = inspectQueue.slice(0, plan.seriesPerRun);
  const leftover = inspectQueue.slice(plan.seriesPerRun);

  for (const id of batch) {
    if (Date.now() > deadline - 6000) {
      leftover.unshift(id);
      continue;
    }
    const listItem = seriesById.get(id);
    if (!listItem) continue;
    try {
      const { info, episodes } = await xtream.getSeriesInfo(source, id);
      report.inspected += 1;

      const known = state.seriesSeen[id];
      const fresh = [];

      if (!known) {
        // أول مرة بنشوف المسلسل: بنسجّل اللي موجود، والجديد بس هو اللي اتضاف
        // بعد ما البوت بدأ يشتغل — عشان ميحصلش طوفان إعلانات قديمة.
        const lastCheckEpoch = state.lastCheckAt
          ? Math.floor(new Date(state.lastCheckAt).getTime() / 1000)
          : 0;
        const baseline = Math.max(state.initEpoch, lastCheckEpoch - 86400);
        const snapshot = {};
        for (const ep of episodes) {
          const season = String(ep.season || 0);
          const num = Number(ep.num) || 0;
          if (num > 0) snapshot[season] = Math.max(snapshot[season] || 0, num);
          if (num > 0 && ep.added > 0 && ep.added > baseline) fresh.push(ep);
        }
        state.seriesSeen[id] = snapshot;
      } else {
        for (const ep of episodes) {
          const season = String(ep.season || 0);
          const num = Number(ep.num) || 0;
          if (num > 0 && num > (known[season] || 0)) fresh.push(ep);
        }
        for (const ep of episodes) {
          const season = String(ep.season || 0);
          const num = Number(ep.num) || 0;
          if (num > 0) known[season] = Math.max(known[season] || 0, num);
        }
        state.seriesSeen[id] = known;
      }

      if (!fresh.length) continue;

      const newestSeason = fresh.reduce((acc, ep) => Math.max(acc, Number(ep.season) || 0), 0);
      const numbers = fresh
        .filter((ep) => (Number(ep.season) || 0) === newestSeason)
        .map((ep) => Number(ep.num) || 0)
        .filter((num) => num > 0);
      const from = numbers.length ? Math.min(...numbers) : 0;
      const to = numbers.length ? Math.max(...numbers) : 0;

      const key = `ep:${id}:${newestSeason}:${from}-${to}`;
      if (postedSet.has(key)) continue;

      const base = seriesItemFrom(info, listItem);
      const newestEp = fresh.slice().sort((a, b) => b.added - a.added)[0] || {};

      candidates.push({
        key,
        kind: 'series',
        seriesId: id,
        name: base.name,
        cover: base.cover || absoluteUrl(newestEp.image),
        story: base.story || trimStory(newestEp.plot),
        country: base.country,
        category: categoryOf(listItem, seriesCategories),
        season: newestSeason || String((info && info.season) || ''),
        episodeFrom: from,
        episodeTo: to,
        added: Math.max(
          xtream.toNumber(listItem.added),
          xtream.toNumber(listItem.last_modified),
          maxOf(fresh.map((ep) => xtream.toNumber(ep.added)))
        ),
        attempts: 0,
      });
    } catch (err) {
      const reason = err && err.message ? err.message : String(err);
      console.error(`[SPIDER TV feed] فشل قراءة حلقات المسلسل ${id}:`, reason);
      report.errors.push(`فشل قراءة حلقات المسلسل ${id}: ${reason}`);
      leftover.unshift(id);
    }
  }

  state.lmPending = leftover.slice(0, INSPECT_QUEUE_MAX);
  state.lmWatermark = Math.max(
    state.lmWatermark,
    maxOf(series.map((item) => xtream.toNumber(item.last_modified)))
  );

  /* ---------------------------- ٦) الأفلام الجديدة ---------------------------- */
  // الفلم بيتعلن مرة واحدة بس لما الـ stream_id يظهر لأول مرة.
  // أي تعديل (صورة/اسم/قصة) بيحرّك last_modified بس ومابيخلقش فلم جديد،
  // فمستحيل يطلّع إعلان. أول فحص بعد التحديث بيسجّل الموجود ومابينشرش حاجة.
  const vodSeenBefore = state.vodSeen || {};
  const vodSeenNow = {};
  const vodSeenInitial = Object.keys(vodSeenBefore).length === 0;
  for (const item of vod) {
    const id = String(item.stream_id == null ? '' : item.stream_id);
    if (!id) continue;
    const added = xtream.toNumber(item.added) || xtream.toNumber(item.last_modified);
    vodSeenNow[id] = added || 0;
    if (vodSeenInitial) continue;
    if (vodSeenBefore[id]) continue;
    if (added <= state.vodWatermark) continue;
    if (state.vodDone[id]) continue;
    const key = `vod:${id}`;
    if (postedSet.has(key)) continue;
    if (candidates.some((candidate) => candidate.key === key)) continue;

    candidates.push({
      key,
      kind: 'movie',
      vodId: id,
      name: String(item.name || item.title || '').trim(),
      cover: absoluteUrl(item.stream_icon || item.cover_big || item.movie_image),
      story: trimStory(item.plot),
      country: xtream.pickCountry(item),
      genre: xtream.pickGenre(item),
      category: categoryOf(item, vodCategories),
      added,
      enriched: false,
      attempts: 0,
    });
  }

  // بنحفظ كل الأفلام اللي شفناها دلوقتي (مش بس اللي اتنشرت)، عشان التعديل
  // على فلم قديم مايتحسبش «فلم جديد» في الفحص اللي بعده.
  state.vodSeen = vodSeenNow;
  {
    const ids = Object.keys(state.vodSeen);
    if (ids.length > VOD_DONE_MAX) {
      ids
        .sort((a, b) => Number(state.vodSeen[a]) - Number(state.vodSeen[b]))
        .slice(0, ids.length - VOD_DONE_MAX)
        .forEach((id) => {
          delete state.vodSeen[id];
        });
    }
  }

  /* ------------------------------ ٧) الطابور ------------------------------ */
  const queue = dedupeByKey([...state.pending, ...candidates]).sort((a, b) => a.added - b.added);

  if (queue.length > MAX_PENDING) {
    const dropped = queue.length - MAX_PENDING;
    queue.length = MAX_PENDING;
    report.warnings.push(`في ${dropped} عنصر زيادة عن حد الطابور، الأحدث هو اللي اتحفظ.`);
  }

  const remaining = queue.slice(0, maxPosts);
  const overflow = queue.slice(maxPosts);
  const runEntries = [];
  const deferredItems = [];

  /* ------------------------------ ٨) النشر ------------------------------ */
  while (remaining.length) {
    if (Date.now() > deadline) {
      report.warnings.push('الوقت خلص في الفحص ده، الباقي هيتنشر في الفحص اللي بعده.');
      break;
    }

    const item = remaining.shift();

    // الفلم بنجيب تفاصيله (النوع والقصة) وقت النشر بس، عشان منعملش نداءات زيادة.
    if (item.kind === 'movie' && !item.enriched) {
      try {
        const { info, movieData } = await xtream.getVodInfo(source, item.vodId);
        const details = info || movieData || {};
        item.genre = item.genre || xtream.pickGenre(details) || xtream.pickGenre(movieData);
        item.country = item.country || xtream.pickCountry(details);
        item.story = item.story || trimStory(details.plot || '');
        item.cover = item.cover || absoluteUrl(details.movie_image || details.cover_big);
        if (!item.category && movieData && movieData.category_id != null) {
          item.category = vodCategories.get(String(movieData.category_id)) || item.category;
        }
        if (!item.name) item.name = String(details.name || '').trim();
      } catch (err) {
        console.error(`[SPIDER TV feed] فشل قراءة تفاصيل الفلم ${item.vodId}:`, err && err.message);
        report.errors.push(`فشل قراءة تفاصيل الفلم ${item.vodId}: ${err && err.message}`);
      }
      item.enriched = true;
    }

    const result = await postItem(item, channel, settings);

    if (result.cardError) {
      report.warnings.push(
        `كارت الإعلان مش اتولد لـ "${item.name}" — البوست نزل بالبوستر العادي: ${result.cardError}`
      );
    }

    if (result.deferred) {
      // الترجمة فشلت: العنصر بيرجع للطابور ويتجرب تاني في الفحص اللي بعده،
      // لحد MAX_TRANSLATE_ATTEMPTS وبعدها بينزل من غير سطر القصة بدل ما يفضل معلّق.
      const key = item.key;
      const fails = (state.translateFails[key] || 0) + 1;
      state.translateFails[key] = fails;

      if (fails >= MAX_TRANSLATE_ATTEMPTS) {
        const retry = await postItem(item, channel, settings, { dropStory: true });
        if (retry.ok) {
          markPosted(state, key);
          state.noStory[key] = new Date().toISOString();
          delete state.translateFails[key];
          state.totals.posted += 1;
          runEntries.push({
            kind: item.kind,
            label: item.name,
            episode: item.episodeTo || null,
            at: new Date().toISOString(),
            ok: true,
            via: retry.via || (item.cover ? 'photo' : 'text'),
            translated: false,
            noStory: true,
          });
          report.warnings.push(
            `«${item.name || 'بدون اسم'}» نزل من غير سطر القصة بعد ${fails} محاولات ترجمة.`
          );
          console.warn(`[SPIDER TV feed] اتنشر بدون قصة بعد ${fails} محاولات: ${item.name} — ${result.error}`);
          report.posted = runEntries.slice();
          state.pending = [...deferredItems, ...remaining, ...overflow];
          await saveState(state);
          continue;
        }
        report.errors.push(`نشر «${item.name}» من غير قصة فشل كمان: ${retry.error}`);
      }

      deferredItems.push(item);
      report.deferred.push({ label: item.name || '', error: result.error, attempts: fails });
      report.warnings.push(
        `الترجمة فشلت، البوست اتأجل (${fails}/${MAX_TRANSLATE_ATTEMPTS}): ${item.name || 'بدون اسم'}`
      );
      console.warn(`[SPIDER TV feed] ترجمة فاشلة، البوست اتأجل: ${item.name} — ${result.error}`);
      state.pending = [...deferredItems, ...remaining, ...overflow];
      await saveState(state);
      continue;
    }

    const entry = {
      kind: item.kind,
      label: item.name,
      episode: item.episodeTo || null,
      at: new Date().toISOString(),
      ok: result.ok,
      via: result.via || (item.cover ? 'photo' : 'text'),
      translated: Boolean(result.translated),
    };

    if (result.ok) {
      markPosted(state, item.key);
      if (item.kind === 'movie' && item.vodId) state.vodDone[item.vodId] = item.added || nowSec;
      state.totals.posted += 1;
      runEntries.push(entry);
      console.log(
        `[SPIDER TV feed] اتنشر: ${item.kind} — ${item.name}${item.episodeTo ? ` (حلقة ${item.episodeTo})` : ''}`
      );
    } else {
      entry.error = result.error;
      item.attempts = (item.attempts || 0) + 1;
      runEntries.push(entry);
      const message = `فشل نشر "${item.name}": ${result.error}`;
      console.error(`[SPIDER TV feed] ${message}`);
      report.errors.push(message);

      if (isFatalTelegramError(result.error)) {
        report.errors.push('تليجرام رافض القناة نفسها — وقفنا النشر لحد ما الإعدادات تتصلح.');
        remaining.unshift(item);
        break;
      }
      if ((item.attempts || 0) < MAX_ATTEMPTS) {
        remaining.push(item);
      }
    }

    report.posted = runEntries.slice();
    state.pending = [...deferredItems, ...remaining, ...overflow];
    await saveState(state);
  }

  report.posted = runEntries;
  state.pending = [...deferredItems, ...remaining, ...overflow];
  report.ok = report.errors.length === 0 || runEntries.some((entry) => entry.ok);

  if (!runEntries.length) {
    report.warnings.push('مفيش حاجة جديدة في الفحص ده.');
  }

  await finish(state, report, startedAt);
  console.log(
    `[SPIDER TV feed] خلص الفحص (${trigger}) في ${report.ms}ms — اتنشر ${report.postedCount}، طابور ${report.pendingAfter}، أخطاء ${report.errors.length}.`
  );
  return report;
}

/** ملخص بسيط للوحة التحكم. */
async function getStatus() {
  const [state, settings] = await Promise.all([getState(), settingsLib.getSettings()]);
  const { source, error } = resolveSource(settings);
  return {
    sourceReady: Boolean(source),
    sourceError: error,
    sourceFromEnv: Boolean(source && source.fromEnv),
    sourceHost: source ? source.base : '',
    telegramReady: telegram.isConfigured(),
    telegramMissing: telegram.missingVars(),
    telegramChannel: settingsLib.resolveChannel(settings),
    tmdbReady: tmdb.isConfigured(),
    cardReady: Boolean(loadCard()),
    cardEnabled: settings.cardEnabled,
    initialized: Boolean(state.initialized),
    initializedAt: state.initializedAt,
    lastCheckAt: state.lastCheckAt,
    lastRun: state.lastRun,
    pending: Array.isArray(state.pending) ? state.pending.length : 0,
    totalPosted: state.totals.posted || 0,
    totalRuns: state.totals.runs || 0,
    paused: settings.paused,
    intervalMinutes: settings.intervalMinutes,
    postsPerRun: settings.postsPerRun,
    m3uUrl: settings.m3uUrl,
    nextDueAt: state.lastRunStartedAt
      ? new Date(new Date(state.lastRunStartedAt).getTime() + settings.intervalMinutes * 60000).toISOString()
      : null,
  };
}

module.exports = {
  STORE_NAME,
  STATE_KEY,
  MAX_PENDING,
  buildCaption,
  getState,
  getStatus,
  runCheck,
  dueInfo,
  resolveSource,
  planLimits,
};
