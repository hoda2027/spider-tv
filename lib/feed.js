'use strict';

/**
 * متابعة سيرفر سبايدر + النشر التلقائي على قناة تليجرام.
 *
 * الفكرة:
 *  - بنقرا قوائم المسلسلات والأفلام من سيرفر سبايدر.
 *  - بنقارن وقت الإضافة (added) بآخر وقت محفوظ عندنا في Netlify Blobs.
 *  - أي حاجة جديدة بتتحول لبوست فيه الصورة والاسم والقسم والقصة.
 *
 * قواعد مهمة:
 *  - أول تشغيل بيسجّل الوقت الحالي بس ومبينشرش أي حاجة (عشان ميحصلش طوفان بوستات قديمة).
 *  - كل تشغيل بينشر عدد محدود، والباقي بيتحفظ في طابور وبيتنشر في التشغيل اللي بعده.
 *  - أي خطأ بيتسجل ومش بيوقّع الموقع.
 */

const xtream = require('./xtream');
const telegram = require('./telegram');
const { getStore } = require('./blobs');

const STORE_NAME = 'spider-tv-feed';
const STATE_KEY = 'state';

const MAX_POSTS_DEFAULT = 5;
const MAX_PENDING = 300;
const POSTED_MEMORY = 500;
const EPISODE_SERIES_PER_RUN = 2;
const EPISODE_QUEUE_MAX = 60;
const MAX_ATTEMPTS = 2;
const PLOT_RAW_LIMIT = 700;
// نفس العمل بينزل على السيرفر أكتر من نسخة (HD و SD مثلاً) — بننشر نسخة واحدة بس.
const NAME_DEDUPE_SECONDS = 6 * 3600;
const RECENT_NAMES_MAX = 800;

/* --------------------------------- الحالة --------------------------------- */

function emptyState() {
  return {
    version: 1,
    initialized: false,
    initializedAt: null,
    seriesWatermark: 0,
    vodWatermark: 0,
    lmWatermark: 0,
    lmPending: [],
    pending: [],
    posted: [],
    recentNames: {},
    lastCheckAt: null,
    lastRun: null,
    totals: { posted: 0, runs: 0, errors: 0 },
  };
}

function normalizeState(raw) {
  const base = emptyState();
  if (!raw || typeof raw !== 'object') return base;
  return {
    version: 1,
    initialized: Boolean(raw.initialized),
    initializedAt: raw.initializedAt || null,
    seriesWatermark: xtream.toNumber(raw.seriesWatermark),
    vodWatermark: xtream.toNumber(raw.vodWatermark),
    lmWatermark: xtream.toNumber(raw.lmWatermark),
    lmPending: Array.isArray(raw.lmPending) ? raw.lmPending.map(String).slice(0, EPISODE_QUEUE_MAX) : [],
    pending: Array.isArray(raw.pending) ? raw.pending.filter((item) => item && item.key) : [],
    posted: Array.isArray(raw.posted) ? raw.posted.map(String) : [],
    recentNames: raw.recentNames && typeof raw.recentNames === 'object' ? raw.recentNames : {},
    lastCheckAt: raw.lastCheckAt || null,
    lastRun: raw.lastRun && typeof raw.lastRun === 'object' ? raw.lastRun : null,
    totals: {
      posted: xtream.toNumber(raw.totals && raw.totals.posted),
      runs: xtream.toNumber(raw.totals && raw.totals.runs),
      errors: xtream.toNumber(raw.totals && raw.totals.errors),
    },
  };
}

async function getState() {
  try {
    const raw = await getStore(STORE_NAME).get(STATE_KEY, { type: 'json' });
    return normalizeState(raw);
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

/* ------------------------------ بناء البوستات ------------------------------ */

function absoluteUrl(value) {
  const text = String(value == null ? '' : value).trim();
  if (!/^https?:\/\//i.test(text)) return '';
  return text;
}

function seriesCandidate(item, categories) {
  const id = String(item.series_id == null ? '' : item.series_id);
  if (!id) return null;
  return {
    key: `series:${id}`,
    kind: 'series',
    name: String(item.name || item.title || '').trim(),
    category: categories.get(String(item.category_id)) || '',
    plot: String(item.plot || '').trim(),
    cover: absoluteUrl(item.cover || item.stream_icon || item.cover_big),
    year: String(item.year || '').trim(),
    added: xtream.toNumber(item.added) || xtream.toNumber(item.last_modified),
    attempts: 0,
  };
}

function vodCandidate(item, categories) {
  const id = String(item.stream_id == null ? '' : item.stream_id);
  if (!id) return null;
  return {
    key: `vod:${id}`,
    kind: 'movie',
    name: String(item.name || item.title || '').trim(),
    category: categories.get(String(item.category_id)) || '',
    plot: String(item.plot || '').trim(),
    cover: absoluteUrl(item.stream_icon || item.cover_big),
    year: String(item.year || '').trim(),
    added: xtream.toNumber(item.added) || xtream.toNumber(item.last_modified),
    attempts: 0,
  };
}

function episodeCandidate(series, seriesCategories, episode) {
  const id = String(series.series_id == null ? '' : series.series_id);
  if (!id) return null;
  return {
    key: `episode:${id}:${episode.season || 0}:${episode.num || 0}`,
    kind: 'episode',
    name: String(series.name || series.title || '').trim(),
    category: seriesCategories.get(String(series.category_id)) || '',
    plot: String(episode.plot || series.plot || '').trim(),
    cover: absoluteUrl(series.cover || series.stream_icon || episode.image),
    year: String(series.year || '').trim(),
    season: episode.season || 0,
    episodeNum: episode.num || 0,
    added: episode.added || 0,
    attempts: 0,
  };
}

/** الكابشن بالعربي بصيغة HTML، ومقطوع بأمان على حد تليجرام (1024 حرف). */
function buildCaption(item) {
  const head = [];
  const isEpisode = item.kind === 'episode';
  const typeLabel = isEpisode ? 'حلقة جديدة — مسلسل' : item.kind === 'movie' ? 'فلم' : 'مسلسل';
  head.push(`🎬 <b>${typeLabel}</b>`);
  head.push('');
  head.push(`<b>${telegram.escapeHtml(item.name)}</b>`);

  if (isEpisode) {
    if (item.episodeFrom && item.episodeTo && item.episodeTo > item.episodeFrom) {
      head.push(`الحلقة: من ${item.episodeFrom} إلى ${item.episodeTo}`);
    } else if (item.episodeNum) {
      head.push(`الحلقة: ${item.episodeNum}`);
    }
    if (item.season && item.season > 0) {
      head.push(`الموسم: ${item.season}`);
    }
  } else if (item.year) {
    head.push(telegram.escapeHtml(item.year));
  }

  if (item.category) head.push(`🗂 داخل تصنيف: ${telegram.escapeHtml(item.category)}`);

  const footer = '#SPIDERTV';
  const headText = head.join('\n');

  const rawPlot = String(item.plot || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PLOT_RAW_LIMIT);

  let caption = headText;
  if (rawPlot) {
    const room = telegram.MAX_CAPTION - headText.length - footer.length - 8;
    const escaped = telegram.escapeHtml(rawPlot);
    if (room > 20) {
      let plotText = escaped;
      if (plotText.length > room) {
        plotText = `${plotText.slice(0, Math.max(0, room - 1)).replace(/&[a-zA-Z#0-9]{0,5}$/, '').trimEnd()}…`;
      }
      caption = `${headText}\n\n📝 ${plotText}`;
    }
  }

  caption = `${caption}\n\n${footer}`;

  if (caption.length > telegram.MAX_CAPTION) {
    caption = `${caption.slice(0, telegram.MAX_CAPTION - 1).replace(/&[a-zA-Z#0-9]{0,5}$/, '')}…`;
  }
  return caption;
}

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

async function postItem(item) {
  const caption = buildCaption(item);

  if (item.cover) {
    const photo = await telegram.sendPhoto(item.cover, caption);
    if (photo.ok) return { ok: true, messageId: photo.messageId, via: 'photo' };
    // لو القناة نفسها مرفوضة، مفيش فايدة نعيد كـ نص — بنبلّغ على طول.
    if (isFatalTelegramError(photo.error)) return { ok: false, error: photo.error };
    // لو الصورة اترفضت (رابط مش متاح، حجم كبير...) بنبعت النص بدالها.
    const text = await telegram.sendMessage(caption);
    if (text.ok) return { ok: true, messageId: text.messageId, via: 'text', note: photo.error };
    return { ok: false, error: `${photo.error} / ${text.error}` };
  }

  const text = await telegram.sendMessage(caption);
  if (text.ok) return { ok: true, messageId: text.messageId, via: 'text' };
  return { ok: false, error: text.error };
}

/* ------------------------------- التشغيل ------------------------------- */

function maxOf(values) {
  let max = 0;
  for (const value of values) {
    if (value > max) max = value;
  }
  return max;
}

function settleValue(result, label, report) {
  if (result.status === 'fulfilled') return result.value;
  const reason = result.reason && result.reason.message ? result.reason.message : String(result.reason);
  console.error(`[SPIDER TV feed] فشل قراءة ${label}:`, reason);
  report.errors.push(`فشل قراءة ${label}: ${reason}`);
  return [];
}

/** اسم العمل من غير علامات الجودة (HD / SD / 1080p...) عشان منكررش نفس العمل. */
function normalizeTitle(name) {
  return String(name == null ? '' : name)
    .toLowerCase()
    .replace(/\b(fhd|uhd|hd|sd|4k|8k|1080p|720p|480p|hevc|hdr|web[- ]?dl|bluray|blu-ray)\b/g, ' ')
    .replace(/[\u0640]/g, '')
    .replace(/[\s\-_.·]+/g, ' ')
    .trim();
}

function recentNameBlocked(state, name, nowSec) {
  const norm = normalizeTitle(name);
  if (!norm) return false;
  const postedAt = Number((state.recentNames || {})[norm]) || 0;
  return postedAt > 0 && nowSec - postedAt < NAME_DEDUPE_SECONDS;
}

function rememberName(state, name, nowSec) {
  const norm = normalizeTitle(name);
  if (!norm) return;
  if (!state.recentNames || typeof state.recentNames !== 'object') state.recentNames = {};
  state.recentNames[norm] = nowSec;

  const keys = Object.keys(state.recentNames);
  if (keys.length > RECENT_NAMES_MAX) {
    keys
      .sort((a, b) => Number(state.recentNames[a]) - Number(state.recentNames[b]))
      .slice(0, keys.length - RECENT_NAMES_MAX)
      .forEach((key) => {
        delete state.recentNames[key];
      });
  }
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
  state.posted.push(key);
  if (state.posted.length > POSTED_MEMORY) {
    state.posted = state.posted.slice(-POSTED_MEMORY);
  }
}

async function finish(state, report, startedAt) {
  report.ms = Date.now() - startedAt;
  report.pendingAfter = Array.isArray(state.pending) ? state.pending.length : 0;
  report.postedCount = report.posted.filter((entry) => entry.ok).length;

  state.lastCheckAt = report.at;
  state.lastRun = {
    at: report.at,
    trigger: report.trigger,
    ok: report.ok,
    firstRun: Boolean(report.firstRun),
    postedCount: report.postedCount,
    posted: report.posted.slice(0, 10),
    errors: report.errors.slice(0, 5),
    pending: report.pendingAfter,
    ms: report.ms,
  };
  state.totals.runs += 1;
  if (report.errors.length) state.totals.errors += 1;

  await saveState(state);
  return report;
}

/**
 * الفحص نفسه. بينادي من الفانكشن المجدولة ومن زرار "افحص دلوقتي".
 * options: { trigger, maxPosts, budgetMs }
 */
async function runCheck(options = {}) {
  const startedAt = Date.now();
  const trigger = String(options.trigger || 'schedule');
  const maxPosts = Math.max(1, Math.min(10, Number(options.maxPosts) || MAX_POSTS_DEFAULT));
  const budgetMs = Math.max(2000, Number(options.budgetMs) || 22000);
  const deadline = startedAt + budgetMs;

  const state = await getState();
  const report = {
    at: new Date().toISOString(),
    trigger,
    ok: false,
    firstRun: false,
    posted: [],
    postedCount: 0,
    pendingBefore: Array.isArray(state.pending) ? state.pending.length : 0,
    pendingAfter: 0,
    skipped: 0,
    errors: [],
    warnings: [],
    ms: 0,
  };

  if (!xtream.isConfigured()) {
    report.errors.push(`إعدادات سيرفر سبايدر ناقصة: ${xtream.missingVars().join(', ')}`);
    console.error(`[SPIDER TV feed] ${report.errors[0]}`);
    await finish(state, report, startedAt);
    return report;
  }

  if (!telegram.isConfigured()) {
    report.errors.push(`إعدادات تليجرام ناقصة: ${telegram.missingVars().join(', ')}`);
    console.error(`[SPIDER TV feed] ${report.errors[0]} — الفحص مش هيعمل أي حاجة لحد ما يتضبطوا.`);
    await finish(state, report, startedAt);
    return report;
  }

  /* --------------------------- ١) قراءة السيرفر --------------------------- */
  const [seriesRes, vodRes, seriesCatsRes, vodCatsRes] = await Promise.allSettled([
    xtream.getSeries(),
    xtream.getVodStreams(),
    xtream.getSeriesCategories(),
    xtream.getVodCategories(),
  ]);

  const series = settleValue(seriesRes, 'قائمة المسلسلات', report);
  const vod = settleValue(vodRes, 'قائمة الأفلام', report);
  const seriesCategories = xtream.mapCategories(settleValue(seriesCatsRes, 'أقسام المسلسلات', report));
  const vodCategories = xtream.mapCategories(settleValue(vodCatsRes, 'أقسام الأفلام', report));

  if (!series.length && !vod.length) {
    report.errors.push('مفيش أي قائمة رجعت من سيرفر سبايدر، الفحص اتلغى من غير ما يتغيّر أي حاجة.');
    console.error('[SPIDER TV feed] مفيش قوائم راجعة من السيرفر.');
    await finish(state, report, startedAt);
    return report;
  }

  const nowSec = Math.floor(Date.now() / 1000);

  /* ------------------------- ٢) أول تشغيل: تسجيل بس ------------------------- */
  if (!state.initialized) {
    state.initialized = true;
    state.initializedAt = new Date().toISOString();
    state.seriesWatermark = Math.max(nowSec, maxOf(series.map((item) => xtream.toNumber(item.added))));
    state.vodWatermark = Math.max(nowSec, maxOf(vod.map((item) => xtream.toNumber(item.added))));
    state.lmWatermark = Math.max(nowSec, maxOf(series.map((item) => xtream.toNumber(item.last_modified))));
    state.pending = [];
    state.lmPending = [];
    report.firstRun = true;
    report.ok = true;
    report.warnings.push('أول تشغيل: سجّلنا وقت البداية ومفيش أي بوست قديم اتنشر.');
    console.log(
      `[SPIDER TV feed] أول تشغيل — مسلسلات: ${series.length}، أفلام: ${vod.length}. مفيش بوستات.`
    );
    await finish(state, report, startedAt);
    return report;
  }

  /* -------------------------- ٣) الجديد في القوائم -------------------------- */
  const postedSet = new Set(state.posted);
  const candidates = [];

  for (const item of series) {
    const candidate = seriesCandidate(item, seriesCategories);
    if (!candidate || candidate.added <= state.seriesWatermark) continue;
    if (!candidate.name) {
      report.skipped += 1;
      continue;
    }
    if (postedSet.has(candidate.key)) continue;
    candidates.push(candidate);
  }

  for (const item of vod) {
    const candidate = vodCandidate(item, vodCategories);
    if (!candidate || candidate.added <= state.vodWatermark) continue;
    if (!candidate.name) {
      report.skipped += 1;
      continue;
    }
    if (postedSet.has(candidate.key)) continue;
    candidates.push(candidate);
  }

  /* --------------------------- ٤) الحلقات الجديدة --------------------------- */
  if (state.lmWatermark > 0) {
    const changed = series
      .filter((item) => xtream.toNumber(item.last_modified) > state.lmWatermark)
      .sort((a, b) => xtream.toNumber(b.last_modified) - xtream.toNumber(a.last_modified))
      .map((item) => String(item.series_id));

    const queue = [];
    const seenIds = new Set();
    for (const id of [...state.lmPending, ...changed]) {
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      queue.push(id);
      if (queue.length >= EPISODE_QUEUE_MAX) break;
    }

    // الحلقات بتتقارن بوقت آخر فحص (مش بوقت تعديل أي مسلسل تاني)،
    // عشان حلقة جديدة لمسلسل ما تضيعش لو مسلسل تاني اتعدل بعدها.
    const lastCheckEpoch = state.lastCheckAt
      ? Math.floor(new Date(state.lastCheckAt).getTime() / 1000)
      : 0;
    const episodeBaseline = Math.max(0, (lastCheckEpoch || state.lmWatermark) - 3600);

    const batch = queue.slice(0, EPISODE_SERIES_PER_RUN);
    const leftover = queue.slice(EPISODE_SERIES_PER_RUN);
    const seriesById = new Map(series.map((item) => [String(item.series_id), item]));

    for (const id of batch) {
      const seriesItem = seriesById.get(id);
      if (!seriesItem) continue;
      if (Date.now() > deadline - 3000) {
        leftover.push(id);
        continue;
      }
      try {
        const { episodes } = await xtream.getSeriesInfo(id);
        const fresh = episodes
          .filter((episode) => episode.added > episodeBaseline)
          .filter((episode) => !postedSet.has(`episode:${id}:${episode.season || 0}:${episode.num || 0}`));
        if (!fresh.length) continue;
        fresh.sort((a, b) => b.added - a.added);
        const candidate = episodeCandidate(seriesItem, seriesCategories, fresh[0]);
        if (candidate && candidate.name) {
          const newestSeason = fresh[0].season || 0;
          const nums = fresh
            .filter((item) => (item.season || 0) === newestSeason)
            .map((item) => Number(item.num) || 0)
            .filter((num) => num > 0);
          if (nums.length > 1) {
            candidate.episodeFrom = Math.min(...nums);
            candidate.episodeTo = Math.max(...nums);
          }
          candidate.extraKeys = fresh.map((item) => `episode:${id}:${item.season || 0}:${item.num || 0}`);
          const seriesKey = `series:${id}`;
          const seriesIndex = candidates.findIndex((item) => item.key === seriesKey);
          if (seriesIndex !== -1) {
            candidates.splice(seriesIndex, 1);
            candidate.extraKeys.push(seriesKey);
          }
          candidates.push(candidate);
        }
      } catch (err) {
        const reason = err && err.message ? err.message : String(err);
        console.error(`[SPIDER TV feed] فشل قراءة حلقات المسلسل ${id}:`, reason);
        report.errors.push(`فشل قراءة حلقات المسلسل ${id}: ${reason}`);
      }
    }

    state.lmPending = leftover.slice(0, EPISODE_QUEUE_MAX);
    state.lmWatermark = Math.max(
      state.lmWatermark,
      maxOf(series.map((item) => xtream.toNumber(item.last_modified)))
    );
  }

  /* ------------------------------ ٥) النشر ------------------------------ */
  const nowSecForNames = Math.floor(Date.now() / 1000);
  const seenTitles = new Set();
  const queue = [];

  for (const item of dedupeByKey([...state.pending, ...candidates]).sort((a, b) => a.added - b.added)) {
    if (item.kind !== 'episode') {
      const norm = normalizeTitle(item.name);
      if (norm && (seenTitles.has(norm) || recentNameBlocked(state, item.name, nowSecForNames))) {
        report.skipped += 1;
        continue;
      }
      if (norm) seenTitles.add(norm);
    }
    queue.push(item);
  }

  if (queue.length > MAX_PENDING) {
    const dropped = queue.length - MAX_PENDING;
    queue.length = MAX_PENDING;
    report.warnings.push(`في ${dropped} عنصر زيادة عن حد الطابور، الأقدم هو اللي اتحفظ.`);
  }

  const remaining = queue.slice(0, maxPosts);
  const overflow = queue.slice(maxPosts);
  const runEntries = [];

  while (remaining.length) {
    if (Date.now() > deadline) {
      report.warnings.push('الوقت خلص في الفحص ده، الباقي هيتنشر في الفحص اللي بعده.');
      break;
    }

    const item = remaining.shift();
    const result = await postItem(item);
    const entry = {
      kind: item.kind,
      label: item.name,
      episode: item.episodeNum || null,
      at: new Date().toISOString(),
      ok: result.ok,
      via: result.via || (item.cover ? 'photo' : 'text'),
    };

    if (result.ok) {
      markPosted(state, item.key);
      if (Array.isArray(item.extraKeys)) {
        for (const extraKey of item.extraKeys) markPosted(state, extraKey);
      }
      if (item.kind !== 'episode') rememberName(state, item.name, Math.floor(Date.now() / 1000));
      state.totals.posted += 1;
      runEntries.push(entry);
      console.log(`[SPIDER TV feed] اتنشر: ${item.kind} — ${item.name}${item.episodeNum ? ` حلقة ${item.episodeNum}` : ''}`);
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
    state.pending = [...remaining, ...overflow];
    await saveState(state);
  }

  report.posted = runEntries;
  state.pending = [...remaining, ...overflow];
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
  const state = await getState();
  return {
    xtreamReady: xtream.isConfigured(),
    xtreamMissing: xtream.missingVars(),
    telegramReady: telegram.isConfigured(),
    telegramMissing: telegram.missingVars(),
    initialized: Boolean(state.initialized),
    initializedAt: state.initializedAt,
    lastCheckAt: state.lastCheckAt,
    lastRun: state.lastRun,
    pending: Array.isArray(state.pending) ? state.pending.length : 0,
    totalPosted: state.totals.posted || 0,
    totalRuns: state.totals.runs || 0,
  };
}

module.exports = {
  STORE_NAME,
  STATE_KEY,
  buildCaption,
  getState,
  getStatus,
  runCheck,
};
