'use strict';

/**
 * تشغيل كروت المباريات: كارت اليوم + كارت «تشاهدون بعد قليل».
 *
 * القواعد:
 *  - كارت اليوم بينزل مرة واحدة في اليوم في الوقت اللي في اللوحة (افتراضي ٠٠:٠٠).
 *    لو السيرفر كان نايم والساعة عدّت، بينزل بس لو لسه فيه ماتشات ما بدأتش؛
 *    لو كل الماتشات بدأت، بيتسجل «فات» ومش بينزل كارت ملوش لازمة.
 *  - كارت «بعد قليل» بينزل لكل ماتش مهم في نافذة حوالين (قبل الضربة بـ lead دقيقة).
 *    كل ماتش ليه مفتاح ثابت، والمفاتيح المنشورة بتتحفظ على القرص، فمهما حصل
 *    restart أو الجولة اشتغلت مرتين، مفيش ماتش هينزل مرتين.
 *  - لو السيرفر كان نايم طول النافذة، الماتش بيتسجل «فات» ومش بينزل متأخر.
 *  - أي فشل في السحب: بنستخدم نسخة اليوم المحفوظة. ولو مفيش نسخة، مفيش كارت
 *    (عمرنا ما بنبعت كارت فاضي) وبيتسجل تحذير في اللوحة.
 */

const fixtures = require('./fixtures');
const fixturesCard = require('./fixtures-card');
const fixturesCaption = require('./fixtures-caption');
const telegram = require('./telegram');
const settingsLib = require('./settings');
const { getStore } = require('./blobs');

const STORE_NAME = 'spider-tv-fixtures';
const STATE_KEY = 'state';
const POSTED_SOON_MAX = 400;
const WINDOW_BEFORE = 5; // دقايق سماحية قبل معاد «قبل الماتش»
const WINDOW_AFTER = 5; // دقايق سماحية بعده

/** دمج كتالوج جديد في المحفوظ من غير تكرار. */
function mergeCatalog(current, next) {
  const base = current && typeof current === 'object' ? current : {};
  const merge = (a, b) => {
    const out = Array.isArray(a) ? a.slice() : [];
    for (const entry of Array.isArray(b) ? b : []) {
      const text = String(entry || '').trim();
      if (text && !out.some((existing) => fixtures.similarName(existing, text))) out.push(text);
    }
    return out;
  };
  return {
    leagues: merge(base.leagues, next && next.leagues),
    cups: merge(base.cups, next && next.cups),
    clubs: merge(base.clubs, next && next.clubs),
  };
}

function emptyState() {
  return {
    version: 1,
    seededAt: null,
    catalog: { leagues: [], cups: [], clubs: [] },
    lastDailyDate: null,
    lastDailyAt: null,
    lastDailyMatches: 0,
    postedSoon: {},
    missedSoon: {},
    cacheDate: null,
    cacheMatches: [],
    cacheAt: null,
    dailyAttempts: { date: null, count: 0 },
    soonAttempts: {},
    lastRun: null,
    totals: { daily: 0, soon: 0, errors: 0 },
  };
}

function normalizeState(raw) {
  const base = emptyState();
  if (!raw || typeof raw !== 'object') return base;
  const posted = {};
  if (raw.postedSoon && typeof raw.postedSoon === 'object') {
    for (const key of Object.keys(raw.postedSoon)) posted[key] = String(raw.postedSoon[key] || '');
  }
  return {
    ...base,
    seededAt: raw.seededAt || null,
    catalog: mergeCatalog({ leagues: [], cups: [], clubs: [] }, raw.catalog),
    lastDailyDate: raw.lastDailyDate || null,
    lastDailyAt: raw.lastDailyAt || null,
    lastDailyMatches: Number(raw.lastDailyMatches) || 0,
    postedSoon: posted,
    missedSoon: raw.missedSoon && typeof raw.missedSoon === 'object' ? raw.missedSoon : {},
    cacheDate: raw.cacheDate || null,
    cacheMatches: Array.isArray(raw.cacheMatches) ? raw.cacheMatches : [],
    cacheAt: raw.cacheAt || null,
    dailyAttempts:
      raw.dailyAttempts && typeof raw.dailyAttempts === 'object'
        ? { date: raw.dailyAttempts.date || null, count: Number(raw.dailyAttempts.count) || 0 }
        : { date: null, count: 0 },
    soonAttempts: raw.soonAttempts && typeof raw.soonAttempts === 'object' ? raw.soonAttempts : {},
    lastRun: raw.lastRun && typeof raw.lastRun === 'object' ? raw.lastRun : null,
    totals: {
      daily: Number(raw.totals && raw.totals.daily) || 0,
      soon: Number(raw.totals && raw.totals.soon) || 0,
      errors: Number(raw.totals && raw.totals.errors) || 0,
    },
  };
}

async function getState() {
  try {
    return normalizeState(await getStore(STORE_NAME).get(STATE_KEY, { type: 'json' }));
  } catch (err) {
    console.error('[SPIDER TV fixtures] مقدرتش أقرا الحالة:', err && err.message);
    return emptyState();
  }
}

async function saveState(state) {
  try {
    const postedKeys = Object.keys(state.postedSoon);
    if (postedKeys.length > POSTED_SOON_MAX) {
      postedKeys
        .sort((a, b) => String(state.postedSoon[a]).localeCompare(String(state.postedSoon[b])))
        .slice(0, postedKeys.length - POSTED_SOON_MAX)
        .forEach((key) => {
          delete state.postedSoon[key];
        });
    }
    await getStore(STORE_NAME).setJSON(STATE_KEY, state);
    return true;
  } catch (err) {
    console.error('[SPIDER TV fixtures] مقدرتش أحفظ الحالة:', err && err.message);
    return false;
  }
}

/* ------------------------------- أول تشغيل ------------------------------- */

/**
 * أول تشغيل بعد نشر جديد، أو بعد ما التخزين يضيع: بنسجّل نقطة البداية ونقفل
 * يوم النهارده من غير ما ينزل أي كارت. نفس قاعدة فحص البوستات بالظبط،
 * عشان السيرفر ما ينشرش حاجة «قديمة» أول ما يقوم.
 */
function isFirstRun(state) {
  return !state.seededAt;
}

function seedFirstRun(state, settings, nowMs, matches) {
  const now = new Date(nowMs).toISOString();
  const lead = Number(settings.fixturesLeadMinutes) || 30;
  const nowMinutes = fixtures.cairoMinutes(nowMs);
  state.seededAt = now;
  // النهارده اتحسب كمتعالج: مفيش كارت يوم عند أول تشغيل مهما كان الوقت.
  state.lastDailyDate = fixtures.cairoDate(nowMs);
  state.lastDailyAt = null;
  state.lastDailyMatches = 0;
  // أي ماتش نافذته مفتوحة دلوقتي بيتسجل «فات» بدل ما ينزل متأخر أول ما يقوم.
  for (const match of Array.isArray(matches) ? matches : []) {
    if (!(match.minutes >= 0)) continue;
    const until = match.minutes - nowMinutes;
    if (until <= lead + WINDOW_BEFORE) state.missedSoon[match.key] = now;
  }
}

/* --------------------------------- الماتشات -------------------------------- */

/** ماتشات اليوم: من النت، ولو فشل السحب بنستخدم نسخة اليوم المحفوظة. */
async function loadToday(settings, state, nowMs) {
  const date = fixtures.cairoDate(nowMs);
  const fetched = await fixtures.fetchMatches(date);
  if (fetched.ok && fetched.matches.length) {
    const list = fixtures.cardMatches(fetched.matches, settings);
    state.cacheDate = date;
    state.cacheMatches = list;
    state.cacheAt = new Date(nowMs).toISOString();
    // بنجمّع كل بطولة وكل نادي شفناه في الداتا عشان اللوحة تعرضهم كصناديق اختيار.
    const catalog = fixtures.catalogFrom(list);
    state.catalog = mergeCatalog(state.catalog, catalog);
    return { ok: true, date, matches: list, source: 'live', error: '' };
  }
  if (state.cacheDate === date && Array.isArray(state.cacheMatches) && state.cacheMatches.length) {
    return {
      ok: true,
      date,
      matches: state.cacheMatches,
      source: 'cache',
      error: fetched.error ? `السحب فشل (${fetched.error}) — استخدمنا نسخة اليوم المحفوظة` : '',
    };
  }
  return { ok: false, date, matches: [], source: 'none', error: fetched.error || 'مفيش ماتشات متاحة' };
}

/** الماتشات اللي لسه ما بدأتش (بنستبعد اللي انتهى أو بدأ خلاص). */
function upcoming(matches, nowMinutes) {
  return (Array.isArray(matches) ? matches : []).filter((match) => {
    if (!(match.minutes >= 0)) return false;
    const status = String(match.status || '');
    if (/انتهت|استراحة|جارية|مباشر|نهاية/.test(status)) return false;
    return match.minutes >= nowMinutes;
  });
}

/* ------------------------------ أدوات النشر ------------------------------ */

const MAX_ATTEMPTS_PER_DAY = 3;

/** صورة سليمة؟ (JPEG أو PNG وحجمها معقول) — عشان مانبعتش ملف ناقص أو فاضي. */
function isImageBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 5000) return false;
  const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const png = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  return jpeg || png;
}

/** بيرجّع لستة صور نضيفة من ناتج الرسمة (صورة واحدة أو أكتر). */
function pagesOf(rendered) {
  const list = Array.isArray(rendered) ? rendered : [rendered];
  return list.filter(isImageBuffer);
}

/** بينشر الكارت: صفحة واحدة بصورة، وأكتر من صفحة كألبوم. */
async function postCard(pages, caption, channel, name) {
  if (pages.length === 1) {
    return telegram.sendPhotoFile(pages[0], `${name}.jpg`, caption, channel);
  }
  return telegram.sendMediaGroup(pages, caption, channel);
}

/* -------------------------------- كارت اليوم ------------------------------- */

function dailyDue(settings, state, nowMs) {
  if (!settings.fixturesEnabled) return false;
  const date = fixtures.cairoDate(nowMs);
  if (state.lastDailyDate === date) return false;
  const [hour, minute] = String(settings.fixturesPostTime || '00:00').split(':').map(Number);
  const target = hour * 60 + minute;
  return fixtures.cairoMinutes(nowMs) >= target;
}

async function runDaily({ trigger, nowMs } = {}) {
  const now = nowMs == null ? Date.now() : nowMs;
  const settings = await settingsLib.getSettings();
  const state = await getState();
  const result = {
    job: 'daily',
    trigger: trigger || 'schedule',
    at: new Date(now).toISOString(),
    ok: false,
    posted: false,
    skipped: '',
    warnings: [],
    errors: [],
    matches: 0,
  };

  if (!settings.fixturesEnabled) {
    result.skipped = 'disabled';
    return result;
  }
  if (!fixturesCard.isReady()) {
    result.skipped = 'renderer-missing';
    result.errors.push('رسمة كروت المباريات لسه مش متاحة على السيرفر.');
    return result;
  }
  // أول تشغيل: بنسجّل النهارده كمتعالج ونخرج من غير نشر.
  if (trigger !== 'manual' && isFirstRun(state)) {
    seedFirstRun(state, settings, now, []);
    await saveState(state);
    result.skipped = 'first-run';
    result.warnings.push('أول تشغيل: سجّلنا نقطة البداية، ومفيش كارت قديم اتنشر.');
    return result;
  }
  // المجدول بينزل مرة واحدة في اليوم في الميعاد اللي في اللوحة؛ الزرار اليدوي بيتخطى الميعاد.
  if (trigger !== 'manual' && !dailyDue(settings, state, now)) {
    result.skipped = 'not-due';
    return result;
  }
  // سقف المحاولات: لو الرسمة عطلانة، بنحاول ٣ مرات ونسجّل فشل بدل ما نلف اليوم كله.
  const todayKey = fixtures.cairoDate(now);
  if (state.dailyAttempts.date !== todayKey) state.dailyAttempts = { date: todayKey, count: 0 };
  if (state.dailyAttempts.count >= MAX_ATTEMPTS_PER_DAY) {
    result.skipped = 'too-many-failures';
    result.errors.push(`كارت اليوم فشل ${MAX_ATTEMPTS_PER_DAY} مرات النهارده — مش هحاول تاني غير بكرة.`);
    return result;
  }

  const today = await loadToday(settings, state, now);
  if (today.error) result.warnings.push(today.error);
  if (!today.ok) {
    result.errors.push(today.error || 'مفيش ماتشات النهارده');
    state.totals.errors += 1;
    await saveState(state);
    return result;
  }

  const matches = upcoming(today.matches, fixtures.cairoMinutes(now));
  if (!matches.length) {
    result.skipped = 'no-upcoming';
    result.warnings.push('مفيش ماتشات لسه ما بدأتش النهارده — مفيش كارت اتنزل.');
    state.lastDailyDate = today.date;
    await saveState(state);
    return result;
  }

  const channel = settingsLib.resolveChannel(settings);
  if (!channel) {
    result.errors.push('مفيش قناة تليجرام محددة.');
    return result;
  }

  const rows = fixtures.mergeCommentators(matches, (await fixtures.fetchCommentators()).map).map((match) => ({
    ...match,
    channelLabel: fixtures.channelLabel(match.channel),
  }));

  state.dailyAttempts.count += 1;
  let rendered = null;
  try {
    rendered = await fixturesCard.renderDaily({
      matches: rows,
      date: today.date,
      dateLabel: fixturesCaption.titleDate(today.date, { latin: true }),
      channel,
      siteUrl: process.env.PUBLIC_URL || '',
    });
  } catch (err) {
    result.errors.push(`رسمة الكارت فشلت: ${err && err.message}`);
    state.totals.errors += 1;
    await saveState(state);
    return result;
  }
  const pages = pagesOf(rendered);
  if (!pages.length) {
    result.errors.push('الرسمة رجّعت صور مش سليمة — مفيش كارت اتبعت.');
    await saveState(state);
    return result;
  }

  const caption = fixturesCaption.dailyCaption(today.date, channel);
  const sent = await postCard(pages, caption, channel, 'spider-fixtures');
  if (!sent.ok) {
    result.errors.push(`تليجرام رفض الكارت: ${sent.error}`);
    state.totals.errors += 1;
    await saveState(state);
    return result;
  }

  state.lastDailyDate = today.date;
  state.dailyAttempts = { date: today.date, count: 0 };
  state.lastDailyAt = new Date(now).toISOString();
  state.lastDailyMatches = rows.length;
  state.totals.daily += 1;
  state.lastRun = { at: new Date(now).toISOString(), job: 'daily', ok: true, matches: rows.length };
  await saveState(state);

  result.ok = true;
  result.posted = true;
  result.matches = rows.length;
  return result;
}

/* ------------------------------ كارت بعد قليل ------------------------------ */

/** الماتشات المهمة اللي حانت نافذتها دلوقتي. */
function soonDue(settings, state, matches, nowMs) {
  if (!settings.fixturesEnabled) return [];
  const lead = Number(settings.fixturesLeadMinutes) || 30;
  const nowMinutes = fixtures.cairoMinutes(nowMs);
  const due = [];
  for (const match of Array.isArray(matches) ? matches : []) {
    if (!(match.minutes >= 0)) continue;
    const until = match.minutes - nowMinutes;
    if (until > lead + WINDOW_BEFORE || until < lead - WINDOW_AFTER) continue;
    if (state.postedSoon[match.key] || state.missedSoon[match.key]) continue;
    if (!fixtures.isImportant(match, settings)) continue;
    due.push(match);
  }
  return due;
}

async function runSoon({ trigger, nowMs } = {}) {
  const now = nowMs == null ? Date.now() : nowMs;
  const settings = await settingsLib.getSettings();
  const state = await getState();
  const result = {
    job: 'soon',
    trigger: trigger || 'schedule',
    at: new Date(now).toISOString(),
    ok: false,
    posted: 0,
    skipped: '',
    warnings: [],
    errors: [],
    matches: [],
  };

  if (!settings.fixturesEnabled) {
    result.skipped = 'disabled';
    return result;
  }
  if (!fixturesCard.isReady()) {
    result.skipped = 'renderer-missing';
    return result;
  }

  const today = await loadToday(settings, state, now);
  if (!today.ok) {
    if (today.error) result.warnings.push(today.error);
    await saveState(state);
    return result;
  }

  // أول تشغيل: بنسجّل نقطة البداية، وأي ماتش نافذته مفتوحة بيتسجل «فات».
  if (trigger !== 'manual' && isFirstRun(state)) {
    seedFirstRun(state, settings, now, today.matches);
    await saveState(state);
    result.skipped = 'first-run';
    result.warnings.push('أول تشغيل: سجّلنا نقطة البداية، ومفيش كارت «بعد قليل» اتنشر.');
    return result;
  }

  const important = fixtures.pickImportant(today.matches, settings);
  const due = soonDue(settings, state, important, now);
  if (!due.length) {
    result.skipped = 'not-due';
    await saveState(state);
    return result;
  }

  const channel = settingsLib.resolveChannel(settings);
  if (!channel) {
    result.errors.push('مفيش قناة تليجرام محددة.');
    return result;
  }

  const commentators = (await fixtures.fetchCommentators()).map;
  for (const match of due) {
    const row = fixtures.mergeCommentators([match], commentators)[0];
    const enriched = { ...row, channelLabel: fixtures.channelLabel(row.channel) };
    const tries = Number(state.soonAttempts[match.key] || 0);
    if (tries >= MAX_ATTEMPTS_PER_DAY) {
      state.missedSoon[match.key] = new Date(now).toISOString();
      result.errors.push(`كارت "${enriched.home} × ${enriched.away}" فشل ${MAX_ATTEMPTS_PER_DAY} مرات — اتسجل فايت.`);
      continue;
    }
    state.soonAttempts[match.key] = tries + 1;

    let rendered = null;
    try {
      rendered = await fixturesCard.renderSoon({
        match: enriched,
        dateLabel: fixturesCaption.titleDate(today.date, { latin: true }),
      });
    } catch (err) {
      result.errors.push(`رسمة كارت «بعد قليل» فشلت: ${err && err.message}`);
      continue;
    }
    const pages = pagesOf(rendered);
    if (!pages.length) {
      result.errors.push('الرسمة رجّعت صور مش سليمة.');
      continue;
    }
    const caption = fixturesCaption.soonCaption(enriched, channel);
    const sent = await postCard(pages, caption, channel, 'spider-soon');
    if (!sent.ok) {
      result.errors.push(`تليجرام رفض كارت "${enriched.home} × ${enriched.away}": ${sent.error}`);
      continue;
    }
    state.postedSoon[match.key] = new Date(now).toISOString();
    delete state.soonAttempts[match.key];
    state.totals.soon += 1;
    result.posted += 1;
    result.matches.push(`${enriched.home} × ${enriched.away}`);
  }

  // الماتشات اللي فاتتها النافذة (السيرفر كان نايم) بتتسجل عشان مايحاولش ينزلها متأخر
  for (const match of important) {
    if (!(match.minutes >= 0)) continue;
    const until = match.minutes - fixtures.cairoMinutes(now);
    if (until < (Number(settings.fixturesLeadMinutes) || 30) - WINDOW_AFTER && !state.postedSoon[match.key]) {
      state.missedSoon[match.key] = new Date(now).toISOString();
    }
  }

  result.ok = result.errors.length === 0 || result.posted > 0;
  state.lastRun = {
    at: new Date(now).toISOString(),
    job: 'soon',
    ok: result.ok,
    posted: result.posted,
    matches: result.matches,
  };
  await saveState(state);
  return result;
}

/* --------------------------------- الحالة --------------------------------- */

/** قايمة العرض = البذرة + اللي ظهر في الداتا، مرتبة عربي. */
function withDefaults(catalog, seed) {
  return sortedUnique([...(seed || []), ...(Array.isArray(catalog) ? catalog : [])]);
}

function sortedUnique(list) {
  const out = [];
  for (const entry of Array.isArray(list) ? list : []) {
    const text = String(entry || '').trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out.sort((a, b) => a.localeCompare(b, 'ar'));
}

async function getStatus(settingsInput) {
  const settings = settingsInput || (await settingsLib.getSettings());
  const state = await getState();
  const now = Date.now();
  const today = fixtures.cairoDate(now);
  const card = fixturesCard.status();
  return {
    enabled: settings.fixturesEnabled,
    rendererReady: card.ready,
    rendererError: card.error,
    postTime: settings.fixturesPostTime,
    leadMinutes: settings.fixturesLeadMinutes,
    leagues: withDefaults(state.catalog.leagues, settingsLib.LEAGUES_SEED),
    cups: withDefaults(state.catalog.cups, settingsLib.CUPS_SEED),
    clubs: withDefaults(state.catalog.clubs, settingsLib.CLUBS_SEED),
    tickedLeagues: settings.fixturesLeagues || [],
    tickedCups: settings.fixturesCups || [],
    tickedClubs: settings.fixturesClubs || [],
    excludedCompetitions: settings.fixturesExcludedCompetitions || [],
    today,
    dailyDoneToday: state.lastDailyDate === today,
    lastDailyAt: state.lastDailyAt,
    lastDailyMatches: state.lastDailyMatches,
    cacheDate: state.cacheDate,
    cacheCount: Array.isArray(state.cacheMatches) ? state.cacheMatches.length : 0,
    postedSoon: Object.keys(state.postedSoon).length,
    lastRun: state.lastRun,
    totals: state.totals,
    telegramReady: telegram.isConfigured(),
  };
}

module.exports = {
  STORE_NAME,
  getState,
  saveState,
  getStatus,
  loadToday,
  upcoming,
  dailyDue,
  soonDue,
  runDaily,
  runSoon,
};
