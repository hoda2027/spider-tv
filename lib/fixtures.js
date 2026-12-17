'use strict';

/**
 * مباريات اليوم من يلا كورة + جدول المعلقين.
 *
 * الفكرة:
 *  - بنقرا صفحة «مركز المباريات» لتاريخ معيّن، وبنطلّع منها: البطولة، الجولة،
 *    الفريقين، وقت الضربة، القناة، وحالة الماتش.
 *  - بنوحّد الشكل في لستة واحدة، وكل ماتش ليه مفتاح ثابت (تاريخ + بطولة + فريقين)
 *    عشان مايتنشرش مرتين مهما حصل restart.
 *  - فلتر «الماتش المهم» بيتحدد بقواعد من الإعدادات (أندية مصر في أفريقيا،
 *    منتخب مصر، ماتشات أبطال أوروبا الكبيرة، ماتشات صلاح).
 *  - المعلق من جدول elgoal، وبيتطابق بأسماء الفريقين مش باسم الماتش.
 *
 * قواعد:
 *  - أي فشل بيرجّع { ok:false, error } ومابيرميش، عشان مايوقفش السيرفر.
 *  - مفيش أي كتابة بالإيد: كل حاجة من الصفحة نفسها.
 */

const MATCHES_URL = String(process.env.FIXTURES_MATCHES_URL || 'https://www.yallakora.com/matches-center').trim();
const COMMENTATORS_URL = String(
  process.env.FIXTURES_COMMENTATORS_URL ||
    'https://elgoal.net/معلقين-مباريات-اليوم-ومعلقين-الاسبوع/'
).trim();
const TIMEOUT_MS = Math.max(3000, Number(process.env.FIXTURES_TIMEOUT_MS) || 12000);
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const NOT_ANNOUNCED = 'لم يعلن بعد';

/* ------------------------------- أدوات نصية ------------------------------- */

function decodeEntities(text) {
  return String(text == null ? '' : text)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(html) {
  return decodeEntities(String(html == null ? '' : html).replace(/<[^>]*>/g, ' '));
}

/** توحيد اسم الفريق للمقارنة: بدون «ال» التعريف، وبدون تشكيل وعلامات. */
function normalizeTeam(name) {
  return String(name == null ? '' : name)
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[إأآا]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\u0621-\u064A0-9a-zA-Z ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^ال/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** تاريخ القاهرة بصيغة YYYY-MM-DD. */
function cairoDate(nowMs) {
  const date = new Date(nowMs == null ? Date.now() : nowMs);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type) => (parts.find((part) => part.type === type) || {}).value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** التاريخ اللي بيتحط في لينك يلا كورة: M/D/YYYY. */
function yallakoraDate(isoDate) {
  const [year, month, day] = String(isoDate || '').split('-');
  if (!year || !month || !day) return '';
  return `${Number(month)}/${Number(day)}/${year}`;
}

/** وقت القاهرة دلوقتي بالدقايق من نص الليل. */
function cairoMinutes(nowMs) {
  const date = new Date(nowMs == null ? Date.now() : nowMs);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type) => Number((parts.find((part) => part.type === type) || {}).value || 0);
  return get('hour') * 60 + get('minute');
}

/** "17:00" => 1020 دقيقة. */
function timeToMinutes(text) {
  const match = String(text || '').match(/(\d{1,2}):(\d{2})/);
  if (!match) return -1;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** 12-hour label with ص/م, زي ٨:٣٠ م. */
function timeLabel(text) {
  const minutes = timeToMinutes(text);
  if (minutes < 0) return '';
  const hour24 = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const suffix = hour24 < 12 ? 'ص' : 'م';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${String(minute).padStart(2, '0')} ${suffix}`;
}

/* --------------------------------- السحب --------------------------------- */

async function fetchText(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'user-agent': UA,
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'ar,en;q=0.8',
      },
    });
    if (!response.ok) throw new Error(`السيرفر رجّع ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

/** إصلاح روابط شعارات يلا كورة (فيها شرطة مائلة معكوسة). */
function crestUrl(src) {
  const text = String(src == null ? '' : src).trim();
  if (!text) return '';
  return text.replace(/\\/g, '/').replace(/^\/\//, 'https://');
}

function parseTime(text) {
  return String(text == null ? '' : text).replace(/[^\d:]/g, '');
}

/**
 * قراءة صفحة مركز المباريات.
 * بترجّع { ok, date, matches: [...] } أو { ok:false, error }.
 */
function parseMatchesPage(html, isoDate) {
  const source = String(html == null ? '' : html);
  const matches = [];

  // تقسيم الصفحة لبلوكات بطولات: كل بلوك بيبدأ بـ <div class="123 matchCard matchesList">
  const blocks = [];
  const blockRe = /<div class="(\d+)\s+matchCard matchesList">/g;
  let found;
  while ((found = blockRe.exec(source))) {
    blocks.push({ id: found[1], start: found.index });
  }
  for (let i = 0; i < blocks.length; i += 1) {
    const end = i + 1 < blocks.length ? blocks[i + 1].start : source.length;
    const chunk = source.slice(blocks[i].start, end);

    const titleMatch = chunk.match(/<h2>\s*([\s\S]*?)\s*<\/h2>/);
    const competition = stripTags(titleMatch ? titleMatch[1] : '');

    // الماتشات جوه البلوك
    const itemRe = /<div liveScoreMatchId="(\d+)"[^>]*>([\s\S]*?)(?=<div liveScoreMatchId="|<\/section>|$)/g;
    let item;
    while ((item = itemRe.exec(chunk))) {
      const matchId = item[1];
      const body = item[2];

      const channelMatch = body.match(/<div class="channel[^"]*">([\s\S]*?)<\/div>/);
      const roundMatch = body.match(/<div class="date">([\s\S]*?)<\/div>/);
      const statusMatch = body.match(/<div class="matchStatus[^"]*">\s*<span>([\s\S]*?)<\/span>/);
      const timeMatch = body.match(/<span class="time">\s*([\s\S]*?)\s*<\/span>/);

      const teamA = body.match(/<div class="teams teamA">([\s\S]*?)<\/div>/);
      const teamB = body.match(/<div class="teams teamB">([\s\S]*?)<\/div>/);

      const teamInfo = (raw) => {
        const chunkHtml = raw || '';
        const nameMatch = chunkHtml.match(/<p>\s*([\s\S]*?)\s*<\/p>/);
        const imgMatch = chunkHtml.match(/<img[^>]+src="([^"]+)"/);
        return {
          name: stripTags(nameMatch ? nameMatch[1] : ''),
          crest: crestUrl(imgMatch ? imgMatch[1] : ''),
        };
      };

      const home = teamInfo(teamA && teamA[1]);
      const away = teamInfo(teamB && teamB[1]);
      if (!home.name || !away.name) continue;

      const time = parseTime(timeMatch ? timeMatch[1] : '');
      const status = stripTags(statusMatch ? statusMatch[1] : '');
      const round = stripTags(roundMatch ? roundMatch[1] : '');
      const channel = stripTags(channelMatch ? channelMatch[1] : '');

      matches.push({
        id: String(matchId),
        date: isoDate,
        competition,
        tournamentId: blocks[i].id,
        round,
        home: home.name,
        away: away.name,
        homeCrest: home.crest,
        awayCrest: away.crest,
        time,
        timeLabel: timeLabel(time),
        minutes: timeToMinutes(time),
        status,
        channel,
        channelRaw: channel,
        key: `${isoDate}|${normalizeTeam(competition)}|${normalizeTeam(home.name)}|${normalizeTeam(away.name)}`,
      });
    }
  }

  // شيل التكرار بنفس المفتاح (نفس الماتش ممكن يظهر مرتين)
  const seen = new Set();
  const unique = [];
  for (const match of matches) {
    if (seen.has(match.key)) continue;
    seen.add(match.key);
    unique.push(match);
  }
  return unique;
}

/** سحب ماتشات يوم. isoDate = YYYY-MM-DD (بتوقيت القاهرة). */
async function fetchMatches(isoDate) {
  const date = isoDate || cairoDate();
  const url = `${MATCHES_URL}?date=${encodeURIComponent(yallakoraDate(date))}`;
  try {
    const html = await fetchText(url);
    const matches = parseMatchesPage(html, date);
    return { ok: true, date, url, matches, error: '' };
  } catch (err) {
    return {
      ok: false,
      date,
      url,
      matches: [],
      error: err && err.name === 'AbortError' ? 'يلا كورة ماردش في الوقت المحدد' : err && err.message ? err.message : 'فشل سحب الماتشات',
    };
  }
}

/* ------------------------------- المعلقين ------------------------------- */

/** قراءة جدول المعلقين: بيرجّع Map مفتاحها «فريق١|فريق٢» موحّدة. */
function parseCommentatorsPage(html) {
  // بنحوّل نهايات السطور والصفوف لعلامة مؤقتة، وبعدين بنشيل الوسوم،
  // عشان stripTags بتلخبط المسافات ومبتسيبش أي \n.
  const MARK = '\u0000';
  const raw = String(html == null ? '' : html)
    .replace(/<br\s*\/?>/gi, MARK)
    .replace(/<\/(tr|p|div|li|h\d)>/gi, MARK)
    .replace(/<\/td>/gi, ' ');
  const text = decodeEntities(raw.replace(/<[^>]*>/g, ' '));
  const map = new Map();
  const pairs = [];
  const lines = text.split(MARK);
  for (const line of lines) {
    const clean = decodeEntities(line).replace(/\s+/g, ' ').trim();
    if (!clean || clean.length > 400) continue;
    if (!/×/.test(clean)) continue;
    // السطر في إلغول بيجي مقسوم بشرطات: «أياكس × خيتافي — المعلق: جواد بدة — القناة: … — 10:00 م»
    const parts = clean.split(/\s+[—–-]\s+|\s*\|\s*/).map((part) => part.trim()).filter(Boolean);
    const pairPart = parts.find((part) => /×/.test(part)) || clean;
    const [left, right] = pairPart.split('×').map((part) => part.trim());
    if (!left || !right) continue;
    const first = normalizeTeam(left);
    const second = normalizeTeam(right);
    if (!first || !second) continue;
    // اسم المعلق: الجزء اللي فيه كلمة «المعلق» وبعده اسم بس.
    let commentator = '';
    for (const part of parts) {
      if (!/المعلق/.test(part)) continue;
      const name = part
        .replace(/^.*?المعلق\s*[:：]?\s*/, '')
        .replace(/\s*[:：].*$/, '')
        .trim();
      if (name) {
        commentator = name;
        break;
      }
    }
    // شكل تاني للجدول: «الأهلي × الزمالك: عصام عبده» من غير كلمة «المعلق».
    if (!commentator) {
      const legacy = clean.match(/^(.{3,80}?)\s*×\s*(.{3,80}?)\s*[:：]\s*(.{2,60})$/);
      if (!legacy) continue;
      const home = legacy[1].trim();
      const away = legacy[2].trim();
      const name = legacy[3].trim();
      if (!normalizeTeam(home) || !normalizeTeam(away) || !name) continue;
      if (/يعلن|قبل المبارا|القناة|بتوقيت|تطبيق|ملعب|لم تبدأ/.test(name)) continue;
      if (/\d/.test(name) || name.length < 2 || name.length > 40) continue;
      const key1 = `${normalizeTeam(home)}|${normalizeTeam(away)}`;
      map.set(key1, name);
      map.set(`${normalizeTeam(away)}|${normalizeTeam(home)}`, name);
      pairs.push({ home, away, commentator: name });
      continue;
    }
    if (/يعلن|قبل المبارا|القناة|بتوقيت|تطبيق|ملعب|لم تبدأ/.test(commentator)) continue;
    if (/\d/.test(commentator)) continue;
    if (commentator.length < 2 || commentator.length > 40) continue;
    map.set(`${first}|${second}`, commentator);
    map.set(`${second}|${first}`, commentator);
    pairs.push({ home: left, away: right, commentator });
  }
  map.pairs = pairs;
  return map;
}

/** سحب جدول المعلقين. أي فشل بيرجّع خريطة فاضية (كله «لم يعلن بعد»). */
async function fetchCommentators() {
  try {
    const html = await fetchText(COMMENTATORS_URL);
    return { ok: true, map: parseCommentatorsPage(html), error: '' };
  } catch (err) {
    return {
      ok: false,
      map: new Map(),
      error: err && err.name === 'AbortError' ? 'جدول المعلقين ماردش' : err && err.message ? err.message : 'فشل سحب المعلقين',
    };
  }
}

/** بيدمج المعلقين على اللستة. اللي مش موجود بيتكتب «لم يعلن بعد». */
function mergeCommentators(matches, map) {
  const table = map instanceof Map ? map : new Map();
  const pairs = Array.isArray(table.pairs) ? table.pairs : [];
  return (Array.isArray(matches) ? matches : []).map((match) => {
    const key = `${normalizeTeam(match.home)}|${normalizeTeam(match.away)}`;
    let name = table.get(key) || '';
    // مطابقة تقريبية لو التطابق الحرفي فشل (إلغول بيكتب الأسماء بشكل مختلف).
    if (!name && pairs.length) {
      const row = pairs.find(
        (pair) =>
          (similarName(pair.home, match.home) && similarName(pair.away, match.away)) ||
          (similarName(pair.home, match.away) && similarName(pair.away, match.home))
      );
      if (row) name = row.commentator;
    }
    return { ...match, commentator: name || NOT_ANNOUNCED, commentatorKnown: Boolean(name) };
  });
}

/* ------------------------------ فلتر المهم ------------------------------ */

/** نسبة تشابه بين نصين (٠ لـ ١) على مسافة التعديل. */
function similarityRatio(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (!x || !y) return 0;
  if (x === y) return 1;
  const rows = x.length + 1;
  const cols = y.length + 1;
  let prev = new Array(cols);
  let curr = new Array(cols);
  for (let j = 0; j < cols; j += 1) prev[j] = j;
  for (let i = 1; i < rows; i += 1) {
    curr[0] = i;
    for (let j = 1; j < cols; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return 1 - prev[cols - 1] / Math.max(x.length, y.length);
}

/** اسم مشدود للمقارنة: من غير مسافات، عشان «ريال مدريد» تساوي «ريالمدريد». */
function tightName(value) {
  return normalizeTeam(value).replace(/\s+/g, '');
}

/**
 * مقارنة أسماء الأندية بين مصدرين مختلفين. إلغول بيغلط في الهجاء
 * (مياليبي / ميالبو سولفورج، ميتلاند / ميتييلاند)، فبنقبل التشابه مش التطابق.
 */
function similarName(a, b) {
  const x = tightName(a);
  const y = tightName(b);
  if (!x || !y) return false;
  if (x === y || x.includes(y) || y.includes(x)) return true;
  return similarityRatio(x, y) >= 0.86;
}

/**
 * البطولة دي دوري ولا كأس؟ (بندخلها في أي مجموعة في اللوحة)
 */
function competitionKind(name) {
  const value = normalizeTeam(name);
  if (/كاس|ابطال|مؤتمر|كونفيدرالي|سوبر|انتركونتيننتال|اولمبياد/.test(value)) return 'cup';
  return 'league';
}

/**
 * البطولة متعلمة في اللوحة؟ لو القوايم فاضية خالص (تثبيت جديد قبل أي ضبط)
 * بنسمح بكل حاجة عشان الكارت مايفضاش فجأة.
 */
function competitionAllowed(competition, settings) {
  const config = settings || {};
  const leagues = Array.isArray(config.fixturesLeagues) ? config.fixturesLeagues : [];
  const cups = Array.isArray(config.fixturesCups) ? config.fixturesCups : [];
  if (!leagues.length && !cups.length) return true;
  const list = competitionKind(competition) === 'cup' ? cups : leagues;
  return list.some((entry) => similarName(entry, competition));
}

/** فيه نادي من الاتنين متعلم في اللوحة؟ (ده اللي بيطلع كارت «بعد قليل») */
function clubTicked(match, settings) {
  const clubs = Array.isArray((settings || {}).fixturesClubs) ? settings.fixturesClubs : [];
  if (!clubs.length) return false;
  return [match.home, match.away].some((team) => clubs.some((club) => similarName(club, team)));
}

/** كتالوج البطولات والأندية اللي ظهرت في الداتا — بيتجمّع عشان اللوحة تعرضه. */
function catalogFrom(matches) {
  const leagues = [];
  const cups = [];
  const clubs = [];
  for (const match of Array.isArray(matches) ? matches : []) {
    const competition = String(match.competition || '').trim();
    if (competition) {
      const bucket = competitionKind(competition) === 'cup' ? cups : leagues;
      if (!bucket.some((entry) => similarName(entry, competition))) bucket.push(competition);
    }
    for (const team of [match.home, match.away]) {
      const name = String(team || '').trim();
      if (name && !clubs.some((entry) => similarName(entry, name))) clubs.push(name);
    }
  }
  return { leagues, cups, clubs };
}

function listHas(list, name) {
  const wanted = normalizeTeam(name);
  if (!wanted) return false;
  return (Array.isArray(list) ? list : []).some((entry) => {
    const value = normalizeTeam(entry);
    return value && (wanted === value || wanted.includes(value) || value.includes(wanted));
  });
}

function textHas(text, needles) {
  const value = normalizeTeam(text);
  return (Array.isArray(needles) ? needles : []).some((needle) => {
    const part = normalizeTeam(needle);
    return part && value.includes(part);
  });
}

/**
 * الماتش مهم ولا لأ.
 * rules: { egyptClubs, africaCompetitions, bigClubs, bigCompetitions, salahTeams, nationalTeam }
 */
function isImportant(match, settings) {
  const config = settings || {};
  // الطريقة الجديدة: النادي متعلم في اللوحة، خلاص الماتش مهم مهما كانت البطولة.
  if (Array.isArray(config.fixturesClubs)) return clubTicked(match, config);
  // توافق مع الشكل القديم (قواعد منفصلة) — للاختبارات والنسخ القديمة.
  const teams = [match.home, match.away];
  const competition = match.competition || '';
  if (listHas(config.nationalTeam, match.home) || listHas(config.nationalTeam, match.away)) return true;
  const african = textHas(competition, config.africaCompetitions);
  if (african && teams.some((team) => listHas(config.egyptClubs, team))) return true;
  const big = textHas(competition, config.bigCompetitions);
  if (big && teams.some((team) => listHas(config.bigClubs, team))) return true;
  if (teams.some((team) => listHas(config.salahTeams, team))) return true;
  return false;
}

function pickImportant(matches, rules) {
  return (Array.isArray(matches) ? matches : []).filter((match) => isImportant(match, rules));
}

/* ------------------------------ اسم القناة ------------------------------ */

/**
 * تحويل اسم القناة للي بيتكتب على الكارت:
 *   beIN العادية   => HDn
 *   beIN اكسترا    => HDn اكسترا
 *   السعودية (ثمانية) => 8.n
 *   الكأس          => 🏆n
 * أي حاجة تانية بتفضل زي ما هي.
 */
function channelLabel(raw) {
  const text = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const normalized = text.replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').toLowerCase();
  const numMatch = normalized.match(/(\d+)/);
  const num = numMatch ? Number(numMatch[1]) : 0;
  const isBein = /bein|بي ?ان|بى ?ان/.test(normalized);
  if (isBein) {
    if (/extra|اكسترا|إكسترا/.test(normalized)) return num ? `HD${num} اكسترا` : 'HD اكسترا';
    return num ? `HD${num}` : 'HD';
  }
  if (/ثمانيه|ثمانية|thmanyah/.test(normalized)) return num ? `8.${num}` : '8.1';
  if (/الكاس|alkass/.test(normalized)) return num ? `🏆${num}` : '🏆1';
  return text;
}

/* --------------------------- فلتر الكارت اليومي --------------------------- */

// رياضات تانية بتظهر في نفس الصفحة ومش مطلوبة على كارت كورة القدم
const NOT_FOOTBALL = ['الطائرة', 'كرة اليد', 'السلة', 'فولي', 'تنس', 'هوكي', 'الكريكيت'];

// درجات أدنى من الأولى
const LOWER_DIVISIONS = ['القسم الثاني', 'القسم الثالث', 'الدرجه الثانيه', 'الدرجة الثانية', 'القسم الرابع'];

function isFootball(match) {
  return !textHas(match.competition || '', NOT_FOOTBALL);
}

function isTopDivision(match, settings) {
  if (textHas(match.competition || '', LOWER_DIVISIONS)) return false;
  const excluded = (settings && settings.fixturesExcludedCompetitions) || [];
  if (excluded.length && textHas(match.competition || '', excluded)) return false;
  // البطولة لازم تكون متعلمة في اللوحة (دوري أو كأس حسب نوعها).
  return competitionAllowed(match.competition || '', settings);
}

/** اللستة اللي بتظهر على كارت اليوم: كورة بس، ودرجات عليا بس، ومش مستبعدة. */
function cardMatches(matches, settings) {
  return (Array.isArray(matches) ? matches : [])
    .filter((match) => isFootball(match) && isTopDivision(match, settings))
    .sort((a, b) => (a.minutes < 0 ? 9999 : a.minutes) - (b.minutes < 0 ? 9999 : b.minutes));
}

module.exports = {
  MATCHES_URL,
  COMMENTATORS_URL,
  NOT_ANNOUNCED,
  normalizeTeam,
  decodeEntities,
  stripTags,
  cairoDate,
  yallakoraDate,
  cairoMinutes,
  timeToMinutes,
  timeLabel,
  parseMatchesPage,
  parseCommentatorsPage,
  fetchMatches,
  fetchCommentators,
  mergeCommentators,
  competitionKind,
  competitionAllowed,
  clubTicked,
  catalogFrom,
  similarName,
  similarityRatio,
  isImportant,
  pickImportant,
  isFootball,
  isTopDivision,
  cardMatches,
  channelLabel,
};
