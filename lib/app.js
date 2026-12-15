'use strict';

/**
 * تطبيق SPIDER TV (Express).
 * الملف ده فيه كل المسارات والصفحات، وبيتصدّر كـ app عشان:
 *   - server.js يشغّله محليًا (node server.js)
 *   - netlify/functions/server.js يلفّه كـ Netlify Function
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const session = require('cookie-session');

const store = require('./lib/store');
const feed = require('./lib/feed');
const settingsLib = require('./lib/settings');
const xtream = require('./lib/xtream');
const { verifyPassword, safeEqual } = require('./lib/auth');
const telegram = require('./lib/telegram');

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const PUBLIC_URL = String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
const ON_NETLIFY = Boolean(process.env.NETLIFY || process.env.NETLIFY_BLOBS_CONTEXT);
// رابط فاتورة Netlify. لو الفريق ليه رابط مخصص، بيتظبط من NETLIFY_BILLING_URL.
const BILLING_URL = String(process.env.NETLIFY_BILLING_URL || '').trim() || 'https://app.netlify.com/user/billing';

/* ----------------------------- فحص الإعدادات ----------------------------- */

const configErrors = [];
if (!ADMIN_PASSWORD) configErrors.push('ADMIN_PASSWORD');
if (!SESSION_SECRET) configErrors.push('SESSION_SECRET');

if (configErrors.length && !ON_NETLIFY) {
  console.error(`\n[SPIDER TV] مشكلة في الإعدادات: ${configErrors.join(' و ')} مش مضبوطين.`);
  console.error('[SPIDER TV] ضيّفهم كمتغيرات بيئة الأول.\n');
  process.exit(1);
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

// على Netlify الملفات بتتحزم جوه الفانكشن بمكان مختلف، فبندوّر على المجلد في أكتر من مكان.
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

const USERNAME_RE = /^[A-Za-z0-9._-]{3,32}$/;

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
// عشان الحزم (زي esbuild على Netlify) تقدر تجمع الملفات صح.
app.engine('ejs', require('ejs').__express);
app.set('view engine', 'ejs');
app.set('views', VIEWS_DIR);
app.disable('x-powered-by');

// لو المتغيرات ناقصة على Netlify، بنورّي صفحة واضحة بدل ما الفانكشن تفشل بصمت.
app.use((req, res, next) => {
  if (!configErrors.length) return next();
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
    res.locals.user = null;
    if (req.session.subId) {
      const subscriber = await store.getSubscriberById(req.session.subId);
      if (subscriber) {
        res.locals.user = subscriber;
      } else {
        delete req.session.subId;
      }
    }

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

function requireSubscriber(req, res, next) {
  if (!res.locals.user) {
    flash(req, 'warning', 'لازم تسجل دخول الأول عشان تشوف صفحتك.');
    return res.redirect('/');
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

/* ------------------------------- المشتركين ------------------------------- */

app.post(
  '/login',
  requireCsrf,
  wrap(async (req, res) => {
    if (isLocked(req)) {
      flash(req, 'error', 'محاولات دخول كتير. استنى ربع ساعة وحاول تاني.');
      return res.redirect('/');
    }

    const username = cleanText(req.body.username, 64);
    const password = String(req.body.password || '');
    const subscriber = await store.getSubscriberByUsername(username);

    if (!subscriber || !verifyPassword(password, subscriber.passwordHash)) {
      noteFailure(req);
      flash(req, 'error', 'اسم المستخدم أو الباسورد غلط.');
      return res.redirect('/');
    }

    clearFailures(req);
    req.session.subId = subscriber.id;
    res.redirect('/me');
  })
);

app.post('/logout', requireCsrf, (req, res) => {
  delete req.session.subId;
  flash(req, 'success', 'تم تسجيل الخروج.');
  res.redirect('/');
});

app.get('/me', requireSubscriber, (req, res) => {
  res.render('me', { title: 'صفحتي' });
});

app.get(
  '/me/download',
  requireSubscriber,
  wrap(async (req, res) => {
    const subscriber = res.locals.user;
    const safeName = subscriber.username.replace(/[^A-Za-z0-9._-]/g, '_');
    const fileName = `spider-tv-${safeName}.m3u`;

    // بنحاول نجيب ملف التشغيل نفسه وننزّله للمشترك.
    // لو الرابط مش راجع ملف نصي (أو حصلت مشكلة)، بنحوّله للرابط الأصلي مباشرة.
    try {
      const controller = new AbortController();
      // أقل من مهلة الفانكشن على Netlify (10 ثواني) عشان نقدر نحوّل للرابط الأصلي بدل ما الطلب يفشل.
      const timer = setTimeout(() => controller.abort(), 8000);
      let upstream;
      try {
        upstream = await fetch(subscriber.m3uUrl, {
          redirect: 'follow',
          signal: controller.signal,
          headers: { 'user-agent': 'SPIDER-TV/1.0' },
        });
      } finally {
        clearTimeout(timer);
      }

      const contentType = String(upstream.headers.get('content-type') || '').toLowerCase();
      const declaredSize = Number(upstream.headers.get('content-length') || 0);
      const tooBig = declaredSize > 5 * 1024 * 1024;
      const looksText = !contentType || /text|mpegurl|octet-stream|json|plain/.test(contentType);

      if (!upstream.ok || tooBig || !looksText) {
        return res.redirect(302, subscriber.m3uUrl);
      }

      const text = await upstream.text();
      if (!/^\s*#EXTM3U/i.test(text)) {
        return res.redirect(302, subscriber.m3uUrl);
      }

      res.setHeader('content-type', 'audio/x-mpegurl; charset=utf-8');
      res.setHeader('content-disposition', `attachment; filename="${fileName}"`);
      return res.send(text);
    } catch (err) {
      return res.redirect(302, subscriber.m3uUrl);
    }
  })
);

/* --------------------------------- الأدمن -------------------------------- */

app.get('/admin/login', (req, res) => {
  if (res.locals.isAdmin) return res.redirect('/admin');
  res.render('admin-login', { title: 'دخول الأدمن' });
});

app.post('/admin/login', requireCsrf, (req, res) => {
  if (isLocked(req)) {
    flash(req, 'error', 'محاولات دخول كتير. استنى ربع ساعة وحاول تاني.');
    return res.redirect('/admin/login');
  }

  const password = String(req.body.password || '');
  if (!safeEqual(password, ADMIN_PASSWORD)) {
    noteFailure(req);
    flash(req, 'error', 'الباسورد غلط.');
    return res.redirect('/admin/login');
  }

  clearFailures(req);
  req.session.isAdmin = true;
  res.redirect('/admin');
});

app.post('/admin/logout', requireAdmin, requireCsrf, (req, res) => {
  delete req.session.isAdmin;
  flash(req, 'success', 'خرجت من لوحة التحكم.');
  res.redirect('/');
});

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

app.get(
  '/admin',
  requireAdmin,
  wrap(async (req, res) => {
    res.render('admin', {
      title: 'لوحة التحكم',
      subscribers: await store.listSubscribers(),
      updates: await store.listUpdates(),
      telegramReady: telegram.isConfigured(),
      billingUrl: BILLING_URL,
      feed: await feedStatus(),
    });
  })
);

// زرار "افحص دلوقتي": بينادي نفس كود الفحص المجدول، بس بميزانية وقت أقصر
// عشان الصفحة ترد قبل ما الفانكشن تقطع الطلب.
app.post(
  '/admin/feed-check',
  requireAdmin,
  requireCsrf,
  wrap(async (req, res) => {
    let report = null;
    try {
      report = await feed.runCheck({ trigger: 'manual', budgetMs: 9000 });
    } catch (err) {
      console.error('[SPIDER TV] الفحص اليدوي وقع:', err && err.stack ? err.stack : err);
      flash(req, 'error', 'الفحص ماقدرش يكمل. جرّب تاني بعد شوية، وهتلاقي التفاصيل في سجل الفانكشن.');
      return res.redirect('/admin');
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

    res.redirect('/admin');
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

    if (m3uUrl && !isHttpUrl(m3uUrl)) {
      flash(req, 'error', 'رابط m3u لازم يبدأ بـ http:// أو https://');
      return res.redirect('/admin');
    }
    if (!settingsLib.INTERVAL_CHOICES.includes(intervalMinutes)) {
      flash(req, 'error', 'اختار مدة الفحص من القايمة (5 / 10 / 15 / 20 / 25 / 30 دقيقة).');
      return res.redirect('/admin');
    }
    if (!settingsLib.POSTS_CHOICES.includes(postsPerRun)) {
      flash(req, 'error', 'اختار عدد البوستات من القايمة.');
      return res.redirect('/admin');
    }

    // بنختبر الرابط قبل ما نحفظه، عشان ما نحفظش رابط مش شغال.
    let note = '';
    if (m3uUrl) {
      const parsed = xtream.parseM3uSource(m3uUrl);
      if (!parsed.ok) {
        flash(req, 'error', parsed.error);
        return res.redirect('/admin');
      }
      const test = await xtream.testConnection(parsed.source, 6000);
      if (!test.ok) {
        flash(req, 'error', `الرابط مش راضي يشتغل: ${test.error}. اتأكد إنه مفتوح على جهازك الأول، وبعدين جرّب تاني.`);
        return res.redirect('/admin');
      }
      note = `والرابط شغال ✅${test.status ? ` (${test.status})` : ''}`;
    } else {
      note = 'مفيش رابط محفوظ — الفحص هيفضل واقف لحد ما تحط الرابط.';
    }

    await settingsLib.saveSettings({ m3uUrl, intervalMinutes, postsPerRun });
    flash(
      req,
      'success',
      `تم الحفظ ✅ الفحص كل ${intervalMinutes} دقيقة، و${postsPerRun} بوست في المرة. ${note}`
    );
    res.redirect('/admin');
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
    res.redirect('/admin');
  })
);

app.post(
  '/admin/subscribers',
  requireAdmin,
  requireCsrf,
  wrap(async (req, res) => {
    const username = cleanText(req.body.username, 32);
    const password = String(req.body.password || '');
    const m3uUrl = cleanText(req.body.m3uUrl, 2000);

    if (!USERNAME_RE.test(username)) {
      flash(req, 'error', 'اسم المستخدم لازم يكون من 3 لـ 32 حرف، حروف إنجليزي أو أرقام أو . _ -');
      return res.redirect('/admin');
    }
    if (password.length < 6) {
      flash(req, 'error', 'الباسورد لازم 6 حروف أو أكثر.');
      return res.redirect('/admin');
    }
    if (!isHttpUrl(m3uUrl)) {
      flash(req, 'error', 'رابط الـ m3u لازم يبدأ بـ http:// أو https://');
      return res.redirect('/admin');
    }
    if (await store.usernameExists(username)) {
      flash(req, 'error', `في مشترك بالفعل باسم "${username}".`);
      return res.redirect('/admin');
    }

    await store.createSubscriber({ username, password, m3uUrl });
    flash(req, 'success', `تم إنشاء المشترك "${username}".`);
    res.redirect('/admin');
  })
);

app.post(
  '/admin/subscribers/:id/delete',
  requireAdmin,
  requireCsrf,
  wrap(async (req, res) => {
    const deleted = await store.deleteSubscriber(req.params.id);
    if (deleted) flash(req, 'success', 'تم مسح المشترك.');
    else flash(req, 'error', 'المشترك مش موجود.');
    res.redirect('/admin');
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
      return res.redirect('/admin');
    }

    const update = await store.createUpdate({ title, body });
    const result = await telegram.publishUpdate(update, siteUrl(req));

    if (result.ok) {
      flash(req, 'success', 'تم نشر التحديث على الموقع وتم إرساله لقناة تليجرام ✅');
    } else {
      flash(
        req,
        'warning',
        `التحديث اتنشر على الموقع، لكن مابعتش لتليجرام: ${result.error}. راجع إعدادات البوت والقناة.`
      );
    }

    res.redirect('/admin');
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
    res.redirect('/admin');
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
    <p class="hint">ضيّفها من Site configuration → Environment variables في Netlify، وبعدين اعمل Deploy جديد.</p>
  </div>
</main>
</body>
</html>`;
}

module.exports = app;
