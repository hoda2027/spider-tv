'use strict';

/**
 * إعدادات الفحص اللي بتتحكم فيها من لوحة التحكم.
 *
 * كل الإعدادات بتتحفظ في ملف JSON على القرص الدائم، عشان الفحص الداخلي
 * يقراها في أي وقت من غير ما نعمل Deploy جديد.
 *
 * القيم:
 *   m3uUrl          رابط m3u بتاع سيرفر سبايدر (الفحص بيمشي عليه)
 *   intervalMinutes كل قد إيه الفحص بيحصل فعلياً (5 / 10 / 15 / 20 / 25 / 30)
 *   postsPerRun     كام بوست ينزلوا في الفحص الواحد
 *   paused          لو true، الفحص المجدول بيقف (زرار الوقف اليدوي)
 *   cardEnabled     لو true، كل بوست بينزل بكارت إعلان متولّد (البوستر + الاسم + السنة + القصة)
 *   fixturesEnabled لو true، كروت المباريات بتشتغل (كارت اليوم + كارت «بعد قليل»)
 *   fixturesPostTime الوقت اللي كارت المباريات بينزل فيه بتوقيت القاهرة (افتراضي 00:00)
 *   fixturesLeadMinutes كام دقيقة قبل ضربة الماتش المهم ينزل كارت «تشاهدون بعد قليل»
 *   fixturesExcludedCompetitions بطولات مستبعدة من الكارت (زي دوري المؤتمر الأوروبي)
 *   fixturesRules قواعد «الماتش المهم» (أندية مصر في أفريقيا، منتخب مصر، أبطال أوروبا، صلاح)
 */

const { getStore } = require('./blobs');

const STORE_NAME = 'spider-tv-feed';
const SETTINGS_KEY = 'settings';

const INTERVAL_CHOICES = [5, 10, 15, 20, 25, 30];
const POSTS_CHOICES = [1, 2, 3, 5, 8, 10];

// القناة الافتراضية لو مفيش لا في اللوحة ولا في متغيرات البيئة.
const DEFAULT_CHANNEL = '@SPIDERM2026';


// القوايم اللي بتتعرض في اللوحة كصناديق اختيار. دي بذرة من داتا يلا كورة الحقيقية،
// واللوحة بتضيف عليها أي بطولة أو نادي جديد يظهر في الداتا بعد كده.
const LEAGUES_SEED = [
  'الدوري الإنجليزي',
  'الدوري الإسباني',
  'الدوري الإيطالي',
  'الدوري الألماني',
  'الدوري البرتغالي',
  'الدوري التركي',
  'الدوري المصري',
  'الدوري السعودي',
  'الدوري التونسي',
  'الدوري الفرنسي',
  'الدوري الهولندي',
];

const CUPS_SEED = [
  'دوري أبطال أوروبا',
  'دوري أبطال أفريقيا',
  'دوري أبطال آسيا',
  'دوري المؤتمر الأوروبي',
  'الكونفيدرالية الأفريقية',
  'كأس العالم',
  'كأس العالم للأندية',
  'كأس ملك أسبانيا',
  'كأس إيطاليا',
  'كأس فرنسا',
  'كأس كاراباو',
  'كأس السوبر السعودي',
  'كأس إنتركونتيننتال',
  'كأس الاتحاد الإنجليزي',
];

const CLUBS_SEED = [
  'الأهلي',
  'الزمالك',
  'بيراميدز',
  'المصري',
  'سيراميكا كليوباترا',
  'البنك الأهلي',
  'مودرن سبورت',
  'ليفربول',
  'ريال مدريد',
  'برشلونة',
  'مانشستر سيتي',
  'مانشستر يونايتد',
  'أرسنال',
  'تشيلسي',
  'بايرن ميونخ',
  'باريس سان جيرمان',
  'يوفنتوس',
  'إنتر ميلان',
  'ميلان',
  'أتلتيكو مدريد',
  'بوروسيا دورتموند',
  'طرابزون سبور',
];

const DEFAULTS = {
  m3uUrl: '',
  intervalMinutes: 10,
  postsPerRun: 5,
  paused: false,
  // فاضية معناها: خُد TELEGRAM_CHANNEL_ID، ولو مش موجود خُد DEFAULT_CHANNEL.
  telegramChannel: '',
  // كارت الإعلان شغال افتراضيًا. لو اتقفل، البوست بينزل بالبوستر الأصلي زي الأول.
  cardEnabled: true,
  // باسورد اللوحة لو اتغيّر من اللوحة (مشفّر). فاضي = استخدم ADMIN_PASSWORD.
  adminPasswordHash: '',
  // شكل اللوحة: dark أو light. الموقع العام مالوش علاقة.
  adminTheme: 'dark',
  // كروت المباريات: مقفولة لحد ما رسمة التصميم تتحط، عشان مفيش كارت فاضي ينزل.
  fixturesEnabled: false,
  fixturesPostTime: '00:00',
  fixturesLeadMinutes: 30,
  fixturesExcludedCompetitions: [],
  fixturesLeagues: LEAGUES_SEED,
  fixturesCups: CUPS_SEED,
  fixturesClubs: CLUBS_SEED,
  fixturesRules: {
    egyptClubs: ['الأهلي', 'الزمالك', 'بيراميدز', 'المصري', 'سيراميكا كليوباترا', 'البنك الأهلي', 'مودرن سبورت'],
    africaCompetitions: ['أفريقيا', 'الأفريقية', 'CAF', 'الكونفدرالية', 'دوري الأبطال الأفريقي'],
    bigClubs: [
      'ريال مدريد',
      'برشلونة',
      'ليفربول',
      'مانشستر سيتي',
      'مانشستر يونايتد',
      'أرسنال',
      'تشيلسي',
      'بايرن ميونخ',
      'باريس سان جيرمان',
      'يوفنتوس',
      'إنتر ميلان',
      'ميلان',
      'أتلتيكو مدريد',
      'بوروسيا دورتموند',
    ],
    bigCompetitions: ['أبطال أوروبا', 'دوري الأبطال', 'كأس العالم للأندية'],
    salahTeams: ['ليفربول'],
    nationalTeam: ['منتخب مصر'],
  },
};

/** لستة نصوص نضيفة (أسماء أندية/بطولات). */
function cleanList(value) {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\n,،]/)
      : [];
  const out = [];
  for (const entry of raw) {
    const text = String(entry == null ? '' : entry).replace(/\s+/g, ' ').trim();
    if (text && !out.includes(text)) out.push(text);
    if (out.length >= 60) break;
  }
  return out;
}

/** وقت بصيغة HH:MM (٢٤ ساعة) وإلا الافتراضي. */
function normalizeClock(value, fallback) {
  const text = String(value == null ? '' : value).trim();
  const match = text.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!match) return fallback;
  return `${String(Number(match[1])).padStart(2, '0')}:${match[2]}`;
}

function normalizeRules(value) {
  const raw = value && typeof value === 'object' ? value : {};
  const base = DEFAULTS.fixturesRules;
  return {
    egyptClubs: cleanList(raw.egyptClubs !== undefined ? raw.egyptClubs : base.egyptClubs),
    africaCompetitions: cleanList(raw.africaCompetitions !== undefined ? raw.africaCompetitions : base.africaCompetitions),
    bigClubs: cleanList(raw.bigClubs !== undefined ? raw.bigClubs : base.bigClubs),
    bigCompetitions: cleanList(raw.bigCompetitions !== undefined ? raw.bigCompetitions : base.bigCompetitions),
    salahTeams: cleanList(raw.salahTeams !== undefined ? raw.salahTeams : base.salahTeams),
    nationalTeam: cleanList(raw.nationalTeam !== undefined ? raw.nationalTeam : base.nationalTeam),
  };
}

/** تحويل قيمة خانة الاختيار لصح/غلط، مع قيمة افتراضية لو الخانة مش موجودة. */
function normalizeFlag(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const text = String(value).trim().toLowerCase();
  if (['1', 'true', 'on', 'yes'].includes(text)) return true;
  if (['0', 'false', 'off', 'no'].includes(text)) return false;
  return fallback;
}

/** تظبيط شكل القناة: @name أو -1001234567890 أو لينك t.me. */
function normalizeChannel(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  const link = text.match(/^(?:https?:\/\/)?(?:www\.)?t\.me\/([A-Za-z0-9_]+)\/?$/i);
  if (link) return `@${link[1]}`;
  if (/^-?\d+$/.test(text)) return text;
  if (text.startsWith('@')) return `@${text.slice(1).trim()}`;
  return `@${text}`;
}

/**
 * القناة اللي هننشر عليها فعلاً:
 * اللي في اللوحة، وإلا TELEGRAM_CHANNEL_ID، وإلا @SPIDERM2026.
 */
function resolveChannel(settings) {
  const fromPanel = normalizeChannel(settings && settings.telegramChannel);
  if (fromPanel) return fromPanel;
  const fromEnv = normalizeChannel(process.env.TELEGRAM_CHANNEL_ID);
  if (fromEnv) return fromEnv;
  return DEFAULT_CHANNEL;
}

function pickChoice(value, choices, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return choices.includes(num) ? num : fallback;
}

function normalize(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  return {
    m3uUrl: String(data.m3uUrl == null ? '' : data.m3uUrl).trim(),
    intervalMinutes: pickChoice(data.intervalMinutes, INTERVAL_CHOICES, DEFAULTS.intervalMinutes),
    postsPerRun: pickChoice(data.postsPerRun, POSTS_CHOICES, DEFAULTS.postsPerRun),
    paused: Boolean(data.paused),
    telegramChannel: normalizeChannel(data.telegramChannel),
    adminPasswordHash: String(data.adminPasswordHash || ''),
    adminTheme: data.adminTheme === 'light' ? 'light' : 'dark',
    cardEnabled: normalizeFlag(data.cardEnabled, DEFAULTS.cardEnabled),
    fixturesEnabled: normalizeFlag(data.fixturesEnabled, DEFAULTS.fixturesEnabled),
    fixturesPostTime: normalizeClock(data.fixturesPostTime, DEFAULTS.fixturesPostTime),
    fixturesLeadMinutes: Math.max(
      5,
      Math.min(180, Number(data.fixturesLeadMinutes) || DEFAULTS.fixturesLeadMinutes)
    ),
    fixturesLeagues: cleanList(
      data.fixturesLeagues !== undefined ? data.fixturesLeagues : DEFAULTS.fixturesLeagues
    ),
    fixturesCups: cleanList(data.fixturesCups !== undefined ? data.fixturesCups : DEFAULTS.fixturesCups),
    fixturesClubs: cleanList(
      data.fixturesClubs !== undefined ? data.fixturesClubs : DEFAULTS.fixturesClubs
    ),
    fixturesExcludedCompetitions: cleanList(
      data.fixturesExcludedCompetitions !== undefined
        ? data.fixturesExcludedCompetitions
        : DEFAULTS.fixturesExcludedCompetitions
    ),
    fixturesRules: normalizeRules(data.fixturesRules),
    updatedAt: data.updatedAt || null,
  };
}

async function getSettings() {
  try {
    const raw = await getStore(STORE_NAME).get(SETTINGS_KEY, { type: 'json' });
    return normalize(raw);
  } catch (err) {
    console.error('[SPIDER TV settings] مقدرتش أقرا الإعدادات:', err && err.message);
    return normalize(null);
  }
}

/** بيدمج التعديل الجديد مع الموجود ويحفظ. بيرجّع الإعدادات النهائية. */
async function saveSettings(patch) {
  const current = await getSettings();
  const next = normalize({
    ...current,
    ...(patch && typeof patch === 'object' ? patch : {}),
    updatedAt: new Date().toISOString(),
  });
  try {
    await getStore(STORE_NAME).setJSON(SETTINGS_KEY, next);
  } catch (err) {
    console.error('[SPIDER TV settings] مقدرتش أحفظ الإعدادات:', err && err.message);
    throw err;
  }
  return next;
}

module.exports = {
  STORE_NAME,
  SETTINGS_KEY,
  INTERVAL_CHOICES,
  POSTS_CHOICES,
  DEFAULTS,
  LEAGUES_SEED,
  CUPS_SEED,
  CLUBS_SEED,
  DEFAULT_CHANNEL,
  normalizeChannel,
  normalizeFlag,
  normalizeClock,
  cleanList,
  normalizeRules,
  resolveChannel,
  getSettings,
  saveSettings,
  normalize,
};
