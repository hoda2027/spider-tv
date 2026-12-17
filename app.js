'use strict';

/**
 * تطبيق SPIDER TV (Express).
 * الملف ده فيه كل المسارات والصفحات، وبيتصدّر كـ app عشان:
 *   - server.js يشغّله على Railway (أو محليًا بـ node server.js)
 *   - سكربتات الاختبار تقدر تلفّه من غير ما تفتح منفذ
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const session = require('cookie-session');

const store = require('./lib/store');
const feed = require('./lib/feed');
const settingsLib = require('./lib/settings');
const fixturesRun = require('./lib/fixtures-run');
const xtream = require('./lib/xtream');
const { hashPassword, verifyPassword, safeEqual } = require('./lib/auth');
const telegram = require('./lib/telegram');

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
// لو SESSION_SECRET مش مضبوط، بنعمل واحد مؤقت كل تشغيل (الجلسات هتتقفل مع كل إعادة تشغيل).
const SESSION_SECRET = String(process.env.SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');
const PUBLIC_URL = String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');

/* ----------------------------- فحص الإعدادات ----------------------------- */

const configErrors = [];
if (!ADMIN_PASSWORD) configErrors.push('ADMIN_PASSWORD');

if (configErrors.length) {
  console.error(`\n[SPIDER TV] مشكلة في الإعدادات: ${configErrors.join(' و ')} مش مضبوط.`);
  console.error('[SPIDER TV] ضيّفه من Variables في مشروع Railway، وبعدين اعمل Redeploy.\n');
}
if (!String(process.env.SESSION_SECRET || '').trim()) {
  console.warn('[SPIDER TV] تنبيه: SESSION_SECRET مش مضبوط — عملت واحد مؤقت، والجلسات هتتقفل مع كل إعادة تشغيل.');
}
if (ADMIN_PASSWORD && ADMIN_PASSWORD.length < 8) {
  console.warn('[SPIDER TV] تنبيه: ADMIN_PASSWORD قصير، الأفضل 12 حرف أو أكثر.');
}
if (SESSION_SECRET && SESSION_SECRET.length < 32) {
  console.warn('[SPIDER TV] تنبيه: SESSION_SECRET قصير، الأفضل 40 حرف عشوائي.');
}
if (!telegram.isConfigured()) {
  console.warn(
    '[SPIDER TV] تنبيه: TELEGRAM_BOT_TOKEN أو TELEGRAM_CHANNEL_ID مش مضبوطين. النشر هيشتغل على الموقع بس مش هيتبعت لتليجرام.'
  );
}

/* --------------------------------- مسارات الملفات --------------------------------- */

// بندوّر على مجلد views و public في أكتر من مكان، عشان الملفات تلاقي نفسها في التشغيل المحلي والاختبارات.
function pickDir(candidates) {
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch (err) {
      /* مش مشكلة، بندوّر على اللي بعده */
    }
  }
  return candidates[0];
}

const VIEWS_DIR = pickDir([
  path.join(__dirname, 'views'),
  path.join(__dirname, '..', '..', 'views'),
  path.join(process.cwd(), 'views'),
]);
const PUBLIC_DIR = pickDir([
  path.join(__dirname, 'public'),
  path.join(__dirname, '..', '..', 'public'),
  path.join(process.cwd(), 'public'),
]);

/* --------------------------------- أدوات --------------------------------- */

function cleanText(value, max) {
  return String(value == null ? '' : value)
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, max);
}

function isHttpUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch (err) {
    return false;
  }
}

const dateFormatter = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
  timeZone: 'Africa/Cairo',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return dateFormatter.format(date);
}

function siteUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  return `${req.protocol}://${req.get('host')}`;
}

function flash(req, type, text) {
  req.session.flash = { type, text };
}

// Express 4 مابيستناش الـ async، فبنلف كل هاندلر بنفسنا.
function wrap(handler) {
  return function wrapped(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

/* ------------------------- محاولات دخول محدودة ------------------------- */

const attempts = new Map();
const MAX_ATTEMPTS = 8;
const LOCK_MS = 15 * 60 * 1000;

function attemptKey(req) {
  return `${req.ip}|${req.path}`;
}

function isLocked(req) {
  const record = attempts.get(attemptKey(req));
  if (!record) return false;
  if (record.until > Date.now()) return true;
  attempts.delete(attemptKey(req));
  return false;
}

function noteFailure(req) {
  const key = attemptKey(req);
  const record = attempts.get(key) || { count: 0, until: 0 };
  record.count += 1;
  if (record.count >= MAX_ATTEMPTS) {
    record.until = Date.now() + LOCK_MS;
    record.count = 0;
  }
  attempts.set(key, record);
}

function clearFailures(req) {
  attempts.delete(attemptKey(req));
}

/* --------------------------------- التطبيق -------------------------------- */

const app = express();

app.set('trust proxy', 1);
// بنسجّل محرك EJS بنفسه بدل ما نسيب Express يعمل require بالاسم،
// عشان أي أداة بتجمع الملفات تقدر تلاقي المحرك بالاسم.
app.engine('ejs', require('ejs').__express);
app.set('view engine', 'ejs');
app.set('views', VIEWS_DIR);
app.disable('x-powered-by');

// لو المتغيرات ناقصة، بنورّي صفحة واضحة بدل ما الموقع يفشل بصمت.
// /healthz بيفضل شغال عشان Railway يعرف إن الخدمة عايشة.
app.use((req, res, next) => {
  if (!configErrors.length || req.path === '/healthz') return next();
  res.status(500).type('html').send(configErrorPage(configErrors));
});

app.use(express.urlencoded({ extended: false, limit: '128kb' }));
app.use('/static', express.static(PUBLIC_DIR, { maxAge: '1h' }));
app.use(
  session({
    name: 'spider.sid',
    keys: [SESSION_SECRET || 'spider-tv-placeholder-secret'],
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  })
);

app.use(
  wrap(async (req, res, next) => {
    // مفيش منطقة مشتركين خلاص؛ بنسيب القيمة null عشان الـ partials اللي بتفحص عليها.
    res.locals.user = null;

    res.locals.isAdmin = Boolean(req.session.isAdmin);
    res.locals.siteName = 'SPIDER TV';
    res.locals.year = new Date().getFullYear();
    res.locals.path = req.path;
    res.locals.formatDate = formatDate;

    if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
    res.locals.csrf = req.session.csrf;

    const pending = req.session.flash;
    if (pending) delete req.session.flash;
    res.locals.flash = pending || null;

    next();
  })
);

function requireCsrf(req, res, next) {
  const sent = req.body && req.body._csrf;
  if (!sent || !safeEqual(sent, req.session.csrf || '')) {
    return res.status(403).render('error', {
      title: 'الطلب مرفوض',
      message: 'الصفحة دي قديمة أو الطلب مش سليم. ارجع للصفحة وحاول تاني.',
    });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!res.locals.isAdmin) return res.redirect('/admin/login');
  next();
}

/* ------------------------------ الصفحة العامة ----------------------------- */

app.get(
  '/',
  wrap(async (req, res) => {
    res.render('index', {
      title: 'آخر التحديثات',
      updates: await store.listUpdates(),
    });
  })
);

/* --------------------------------- الأدمن -------------------------------- */

app.get('/admin/login', (req, res) => {
  if (res.locals.isAdmin) return res.redirect('/admin' + backTab(req));
  res.render('admin-login', { title: 'دخول الأدمن' });
});

app.post(
  '/admin/login',
  requireCsrf,
  wrap(async (req, res) => {
    if (isLocked(req)) {
      flash(req, 'error', 'محاولات دخول كتير. استنى ربع ساعة وحاول تاني.');
      return res.redirect('/admin/login');
    }

    const password = String(req.body.password || '');
    if (!(await passwordMatches(password))) {
      noteFailure(req);
      flash(req, 'error', 'الباسورد غلط.');
      return res.redirect('/admin/login');
    }

    clearFailures(req);
    req.session.isAdmin = true;
    res.redirect('/admin' + backTab(req));
  })
);

/**
 * الباسورد الصح: اللي اتغيّر من اللوحة لو موجود (متشفّر)، وإلا متغير البيئة.
 * المتغير بيفضل موجود كبداية بس، عشان لو الباسورد اتنسي يقدر يرجّع من Railway.
 */
async function passwordMatches(password) {
  let stored = '';
  try {
    stored = String((await settingsLib.getSettings()).adminPasswordHash || '');
  } catch (err) {
    stored = '';
  }
  if (stored) return verifyPassword(password, stored);
  return safeEqual(password, ADMIN_PASSWORD);
}

app.post('/admin/logout', requireAdmin, requireCsrf, (req, res) => {
  delete req.session.isAdmin;
  flash(req, 'success', 'خرجت من لوحة التحكم.');
  res.redirect('/');
});

/** حالة كروت المباريات للوحة — لو حصل خطأ الصفحة تفضل شغالة. */
async function fixturesStatus() {
  try {
    return await fixturesRun.getStatus();
  } catch (err) {
    console.error('[SPIDER TV] مقدرتش أقرا حالة كروت المباريات:', err && err.message);
    return {
      enabled: false,
      rendererReady: false,
      rendererError: 'مقدرتش أقرا الحالة',
      postTime: '00:00',
      leadMinutes: 30,
      today: '',
      dailyDoneToday: false,
      lastDailyAt: null,
      lastDailyMatches: 0,
      cacheDate: null,
      cacheCount: 0,
      postedSoon: 0,
      lastRun: null,
      totals: { daily: 0, soon: 0, errors: 0 },
      telegramReady: telegram.isConfigured(),
    };
  }
}

async function feedStatus() {
  // لو التخزين وقع لأي سبب، لوحة التحكم تفضل شغالة بدل ما الصفحة تقع.
  try {
    return await feed.getStatus();
  } catch (err) {
    console.error('[SPIDER TV] مقدرتش أقرا حالة متابعة السيرفر:', err && err.message);
    return {
      sourceReady: false,
      sourceError: 'مقدرتش أقرا الإعدادات من التخزين. جرّب تحدّث الصفحة.',
      sourceFromEnv: false,
      sourceHost: '',
      telegramReady: telegram.isConfigured(),
      telegramMissing: telegram.missingVars(),
      telegramChannel: settingsLib.resolveChannel(null),
      tmdbReady: false,
      cardReady: false,
      cardEnabled: true,
      initialized: false,
      initializedAt: null,
      lastCheckAt: null,
      lastRun: null,
      pending: 0,
      totalPosted: 0,
      totalRuns: 0,
      paused: false,
      intervalMinutes: settingsLib.DEFAULTS.intervalMinutes,
      postsPerRun: settingsLib.DEFAULTS.postsPerRun,
      m3uUrl: '',
      nextDueAt: null,
      readFailed: true,
    };
  }
}

// تقسيم اللوحة لأقسام: كل لينك بيحمّل نفس الصفحة بس بقسم مختلف (?tab=).
// أقسام اللوحة: إضافة قسم أو دمج اتنين = تعديل السطر ده بس.
const ADMIN_SECTIONS = [
  { id: 'feed', label: 'الفحص' },
  { id: 'fixtures', label: 'كروت المباريات' },
  { id: 'updates', label: 'التحديثات' },
  { id: 'status', label: 'الحالة' },
  { id: 'settings', label: 'ضبط' },
];
const ADMIN_TABS = ADMIN_SECTIONS.map((section) => section.id);

function backTab(req) {
  const raw = (req.body && req.body.tab) || (req.query && req.query.tab) || '';
  return ADMIN_TABS.includes(raw) ? `?tab=${raw}` : '';
}

app.get(
  '/admin',
  requireAdmin,
  wrap(async (req, res) => {
    res.render('admin', {
      title: 'لوحة التحكم',
      tab: ADMIN_TABS.includes(req.query.tab) ? req.query.tab : ADMIN_SECTIONS[0].id,
      sections: ADMIN_SECTIONS,
      adminTheme: (await settingsLib.getSettings()).adminTheme === 'light' ? 'light' : 'dark',
      updates: await store.listUpdates(),
      telegramReady: telegram.isConfigured(),
      feed: await feedStatus(),
      fixtures: await fixturesStatus(),
    });
  })
);

// زرار "افحص دلوقتي": بينادي نفس كود الفحص الداخلي، بميزانية أقصر
// عشان الصفحة ترد في وقت معقول.
app.post(
  '/admin/feed-check',
  requireAdmin,
  requireCsrf,
  wrap(async (req, res) => {
    let report = null;
    try {
      report = await feed.runCheck({ trigger: 'manual', budgetMs: 45000 });
    } catch (err) {
      console.error('[SPIDER TV] الفحص اليدوي وقع:', err && err.stack ? err.stack : err);
      flash(req, 'error', 'الفحص ماقدرش يكمل. جرّب تاني بعد شوية، وهتلاقي التفاصيل في سجل السيرفر.');
      return res.redirect('/admin' + backTab(req));
    }

    if (report.firstRun) {
      flash(
        req,
        'success',
        'أول فحص خلص ✅ سجّلنا وقت البداية. من دلوقتي أي حاجة جديدة تنزل على السيرفر هتتنشر على القناة أوتوماتيك.'
      );
    } else if (report.postedCount > 0) {
      flash(req, 'success', `الفحص خلص ✅ اتنشر ${report.postedCount} بوست على القناة.`);
    } else if (report.errors.length) {
      flash(req, 'warning', `الفحص خلص بس فيه مشكلة: ${report.errors[0]}`);
    } else {
      flash(req, 'success', 'الفحص خلص ✅ مفيش حاجة جديدة تنشر.');
    }

    res.redirect('/admin' + backTab(req));
  })
);

/* ------------------------- إعدادات الفحص من اللوحة ------------------------- */

app.post(
  '/admin/settings',
  requireAdmin,
  requireCsrf,
  wrap(async (req, res) => {
    const m3uUrl = cleanText(req.body.m3uUrl, 2000);
    const intervalMinutes = Number(req.body.intervalMinutes);
    const postsPerRun = Number(req.body.postsPerRun);
    const telegramChannel = settingsLib.normalizeChannel(req.body.telegramChannel);
    // خانة الاختيار بتبعت «on» لما تكون متعلمة، ومبتتبعتش خالص لما تتشال.
    const cardEnabled = settingsLib.normalizeFlag(req.body.cardEnabled, false);
    const fixturesEnabled = settingsLib.normalizeFlag(req.body.fixturesEnabled, false);
    const currentExcluded = (await settingsLib.getSettings()).fixturesExcludedCompetitions || [];
    const fixturesPostTime = settingsLib.normalizeClock(
      req.body.fixturesPostTime,
      settingsLib.DEFAULTS.fixturesPostTime
    );
    const fixturesLeadMinutes = Math.max(
      5,
      Math.min(180, Number(req.body.fixturesLeadMinutes) || settingsLib.DEFAULTS.fixturesLeadMinutes)
    );
    const fixturesExcludedCompetitions = Object.prototype.hasOwnProperty.call(
      req.body,
      'fixturesExcludedCompetitions'
    )
      ? settingsLib.cleanList(req.body.fixturesExcludedCompetitions)
      : currentExcluded;
    const currentSettings = await settingsLib.getSettings();
    // القوايم بتتغير بس لو الخانة اتبعتت فعلًا — عشان أي حفظ من غيرها مايمسحهاش.
    const has = (field) => Object.prototype.hasOwnProperty.call(req.body, field);
    // صناديق الاختيار: المتعلم بيتبعت، والمش متعلم مابيتبعتش خالص.
    // الحقل المخفي fixturesGroups بيقولنا إن الفورم اتقدم أصلًا، عشان نقدر نفرّغ المجموعة.
    const groupsSubmitted = has('fixturesGroups');
    const groupList = (field, fallback) =>
      groupsSubmitted ? settingsLib.cleanList(req.body[field]) : fallback;
    const fixturesLeagues = groupList('fixturesLeagues', currentSettings.fixturesLeagues);
    const fixturesCups = groupList('fixturesCups', currentSettings.fixturesCups);
    const fixturesClubs = groupList('fixturesClubs', currentSettings.fixturesClubs);

    if (m3uUrl && !isHttpUrl(m3uUrl)) {
      flash(req, 'error', 'رابط m3u لازم يبدأ بـ http:// أو https://');
      return res.redirect('/admin' + backTab(req));
    }
    if (!settingsLib.INTERVAL_CHOICES.includes(intervalMinutes)) {
      flash(req, 'error', 'اختار مدة الفحص من القايمة (5 / 10 / 15 / 20 / 25 / 30 دقيقة).');
      return res.redirect('/admin' + backTab(req));
    }
    if (!settingsLib.POSTS_CHOICES.includes(postsPerRun)) {
      flash(req, 'error', 'اختار عدد البوستات من القايمة.');
      return res.redirect('/admin' + backTab(req));
    }
    if (telegramChannel && !/^(@[A-Za-z][A-Za-z0-9_]{3,}|-?\d{6,})$/.test(telegramChannel)) {
      flash(req, 'error', 'اسم القناة مش سليم. اكتب @اسم_القناة أو رقم الآي دي بتاعها.');
      return res.redirect('/admin' + backTab(req));
    }

    // بنختبر الرابط قبل ما نحفظه، عشان ما نحفظش رابط مش شغال.
    let note = '';
    if (m3uUrl) {
      const parsed = xtream.parseM3uSource(m3uUrl);
      if (!parsed.ok) {
        flash(req, 'error', parsed.error);
        return res.redirect('/admin' + backTab(req));
      }
      const test = await xtream.testConnection(parsed.source, 6000);
      if (!test.ok) {
        flash(req, 'error', `الرابط مش راضي يشتغل: ${test.error}. اتأكد إنه مفتوح على جهازك الأول، وبعدين جرّب تاني.`);
        return res.redirect('/admin' + backTab(req));
      }
      note = `والرابط شغال ✅${test.status ? ` (${test.status})` : ''}`;
    } else {
      note = 'مفيش رابط محفوظ — الفحص هيفضل واقف لحد ما تحط الرابط.';
    }

    await settingsLib.saveSettings({
      m3uUrl,
      intervalMinutes,
      postsPerRun,
      telegramChannel,
      cardEnabled,
      fixturesEnabled,
      fixturesPostTime,
      fixturesLeadMinutes,
      fixturesExcludedCompetitions,
      fixturesLeagues,
      fixturesCups,
      fixturesClubs,
    });
    const channelNote = `القناة: ${settingsLib.resolveChannel({ telegramChannel })}`;
    const cardNote = cardEnabled ? 'وكارت الإعلان شغال.' : 'وكارت الإعلان مقفول — البوستات هتنزل بالبوستر الأصلي.';
    const fixturesNote = fixturesEnabled
      ? `وكروت المباريات شغالة (كارت اليوم الساعة ${fixturesPostTime}، وكارت «بعد قليل» قبل كل ماتش مهم بـ ${fixturesLeadMinutes} دقيقة).`
      : 'وكروت المباريات مقفولة.';
    flash(
      req,
      'success',
      `تم الحفظ ✅ الفحص كل ${intervalMinutes} دقيقة، و${postsPerRun} بوست في المرة. ${channelNote}. ${cardNote} ${fixturesNote} ${note}`
    );
    res.redirect('/admin' + backTab(req));
  })
);

app.post(
  '/admin/fixtures-daily',
  requireAdmin,
  requireCsrf,
  wrap(async (req, res) => {
    let result = null;
    try {
      result = await fixturesRun.runDaily({ trigger: 'manual' });
    } catch (err) {
      console.error('[SPIDER TV] كارت المباريات اليدوي وقع:', err && err.stack ? err.stack : err);
      flash(req, 'error', 'كارت المباريات ماقدرش يكمل. التفاصيل في سجل السيرفر.');
      return res.redirect('/admin' + backTab(req));
    }

    if (result.posted) {
      flash(req, 'success', `كارت مباريات اليوم اتنزل على القناة (${result.matches} ماتش) ✅`);
    } else if (result.skipped === 'disabled') {
      flash(req, 'warning', 'كروت المباريات مقفولة من الإعدادات — علّم على الخانة الأول.');
    } else if (result.skipped === 'renderer-missing') {
      flash(req, 'warning', 'رسمة كروت المباريات لسه مش متاحة على السيرفر، فمفيش كارت اتبعت.');
    } else if (result.skipped === 'no-upcoming') {
      flash(req, 'warning', 'مفيش ماتشات لسه ما بدأتش النهارده، فمفيش كارت اتنزل.');
    } else if (result.errors.length) {
      flash(req, 'error', `مفيش كارت: ${result.errors[0]}`);
    } else {
      flash(req, 'warning', 'مفيش حاجة اتبعتت.');
    }
    res.redirect('/admin' + backTab(req));
  })
);

app.post(
  '/admin/password',
  requireAdmin,
  requireCsrf,
  wrap(async (req, res) => {
    const current = String(req.body.currentPassword || '');
    const next = String(req.body.newPassword || '');
    const confirm = String(req.body.confirmPassword || '');

    if (!(await passwordMatches(current))) {
      flash(req, 'error', 'الباسورد الحالي غلط.');
      return res.redirect('/admin' + backTab(req));
    }
    if (next.length < 8) {
      flash(req, 'error', 'الباسورد الجديد لازم ٨ حروف على الأقل.');
      return res.redirect('/admin' + backTab(req));
    }
    if (next !== confirm) {
      flash(req, 'error', 'الباسورد الجديد وتأكيده مش زي بعض.');
      return res.redirect('/admin' + backTab(req));
    }

    await settingsLib.saveSettings({ adminPasswordHash: hashPassword(next) });
    flash(req, 'success', 'الباسورد اتغيّر ✅ استخدم الباسورد الجديد من المرة الجاية.');
    res.redirect('/admin' + backTab(req));
  })
);

app.post(
  '/admin/theme',
  requireAdmin,
  requireCsrf,
  wrap(async (req, res) => {
    const current = (await settingsLib.getSettings()).adminTheme === 'light' ? 'light' : 'dark';
    await settingsLib.saveSettings({ adminTheme: current === 'light' ? 'dark' : 'light' });
    res.redirect('/admin' + backTab(req));
  })
);

app.post(
  '/admin/pause',
  requireAdmin,
  requireCsrf,
  wrap(async (req, res) => {
    const current = await settingsLib.getSettings();
    const paused = !current.paused;
    await settingsLib.saveSettings({ paused });
    flash(
      req,
      'success',
      paused
        ? 'الفحص وقف ⏸ مفيش أي بوست هينزل لحد ما تدوس «رجّع الفحص».'
        : 'الفحص رجع شغال ▶️ هيفحص في ميعاده.'
    );
    res.redirect('/admin' + backTab(req));
  })
);

app.post(
  '/admin/updates',
  requireAdmin,
  requireCsrf,
  wrap(async (req, res) => {
    const title = cleanText(req.body.title, 160);
    const body = cleanText(req.body.body, 4000);

    if (!title || !body) {
      flash(req, 'error', 'لازم تكتب عنوان ونص التحديث.');
      return res.redirect('/admin' + backTab(req));
    }

    const update = await store.createUpdate({ title, body });
    const channel = settingsLib.resolveChannel(await settingsLib.getSettings());
    const result = await telegram.publishUpdate(update, siteUrl(req), channel);

    if (result.ok) {
      flash(req, 'success', 'تم نشر التحديث على الموقع وتم إرساله لقناة تليجرام ✅');
    } else {
      flash(
        req,
        'warning',
        `التحديث اتنشر على الموقع، لكن مابعتش لتليجرام: ${result.error}. راجع إعدادات البوت والقناة.`
      );
    }

    res.redirect('/admin' + backTab(req));
  })
);

app.post(
  '/admin/updates/:id/delete',
  requireAdmin,
  requireCsrf,
  wrap(async (req, res) => {
    const deleted = await store.deleteUpdate(req.params.id);
    if (deleted) flash(req, 'success', 'تم مسح التحديث من الموقع.');
    else flash(req, 'error', 'التحديث مش موجود.');
    res.redirect('/admin' + backTab(req));
  })
);

/* --------------------------------- صحّة --------------------------------- */

app.get('/healthz', (req, res) => {
  res.type('text/plain').send('ok');
});

/* ------------------------------ صفحات الخطأ ------------------------------ */

app.use((req, res) => {
  res.status(404).render('error', {
    title: 'الصفحة مش موجودة',
    message: 'الرابط ده مش موجود. ارجع للصفحة الرئيسية.',
  });
});

app.use((err, req, res, next) => {
  console.error('[SPIDER TV] خطأ غير متوقع:', err);
  if (res.headersSent) return next(err);
  res.status(500).render('error', {
    title: 'حصل خطأ',
    message: 'حصل خطأ في السيرفر. جرّب تحدّث الصفحة بعد شوية.',
  });
});

function configErrorPage(missing) {
  const items = missing.map((name) => `<li><code>${name}</code></li>`).join('');
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>إعدادات ناقصة · SPIDER TV</title>
<link rel="stylesheet" href="/static/styles.css">
</head>
<body>
<main class="wrap">
  <div class="card">
    <h2 class="card-title">إعدادات ناقصة</h2>
    <p class="muted">الموقع شغال، بس ناقصه المتغيرات دي:</p>
    <ul>${items}</ul>
    <p class="hint">ضيّفها من Settings → Variables في مشروع Railway، وبعدين اعمل Redeploy.</p>
  </div>
</main>
</body>
</html>`;
}

module.exports = app;
