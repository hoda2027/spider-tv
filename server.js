'use strict';

/**
 * تشغيل SPIDER TV — نقطة البداية على Railway.
 *
 *  ١) بيشغّل الموقع (Express) على process.env.PORT.
 *  ٢) بيشغّل الفحص الداخلي بدل أي جدولة خارجية:
 *     كل دقيقة بيبص هل الفحص مستحق (حسب المدة المختارة في اللوحة)،
 *     ولو مستحق بينادي نفس كود الفحص اللي زرار «افحص دلوقتي» بينادي عليه.
 *  ٣) بيبعت طلب خارجي صغير كل شوية، عشان الخدمة ما تنامش على خطة Railway المجانية.
 *
 * كل البيانات بتتحفظ في ملفات JSON على القرص الدائم في DATA_DIR (افتراضي /data).
 */

const app = require('./app');
const feed = require('./lib/feed');
const fixturesRun = require('./lib/fixtures-run');
const { DATA_DIR } = require('./lib/blobs');

const PORT = Number(process.env.PORT) || 3000;

/** كل قد إيه بنبص هل الفحص مستحق. المدة الحقيقية بين الفحوصات بتتحدد من اللوحة. */
const TICK_MS = Math.max(1000, Number(process.env.SCHEDULER_TICK_MS) || 60000);

/** أقصى وقت للفحص الواحد. على سيرفر شغال ٢٤ ساعة مفيش حد زمني صارم. */
const CHECK_BUDGET_MS = Math.max(10000, Number(process.env.CHECK_BUDGET_MS) || 180000);

/**
 * طلب خارجي كل ٣ دقايق. على خطة Railway المجانية الخدمة بتنام لو مفيش اتصال
 * خارجي لمدة ٥–١٠ دقايق، والطلب ده بيخليها صاحية مهما كانت مدة الفحص المختارة.
 */
const KEEPALIVE_MS = Math.max(60000, Number(process.env.KEEPALIVE_MS) || 180000);
const KEEPALIVE_URL = String(process.env.KEEPALIVE_URL || 'https://api.telegram.org/').trim();

/** تأخير أول بصّة بعد ما السيرفر يقوم (افتراضي ٥ ثواني). */
const FIRST_CHECK_MS = Math.max(0, Number(process.env.FIRST_CHECK_DELAY_MS || 5000));

let firstTimer = null;
let checkTimer = null;
let fixturesTimer = null;
let keepAliveTimer = null;
// قفل واحد لكل الشغل: وظيفة واحدة بس بتشتغل في اللحظة (بوستات أو كارت مباريات).
let checking = false;
let stopping = false;

async function runScheduledCheck() {
  if (checking || stopping) return;
  checking = true;
  try {
    const report = await feed.runCheck({ trigger: 'schedule', budgetMs: CHECK_BUDGET_MS });
    if (report.skipped === 'paused' || report.skipped === 'not-due') return;
    if (report.firstRun) {
      console.log('[SPIDER TV] أول فحص: سجّلنا نقطة البداية، ومفيش أي حاجة قديمة اتنشرت.');
      return;
    }
    if (report.postedCount > 0) {
      console.log(`[SPIDER TV] الفحص خلص: اتنشر ${report.postedCount} بوست، وفي الطابور ${report.pendingAfter}.`);
      return;
    }
    if (report.errors.length) {
      console.warn(`[SPIDER TV] الفحص خلص بمشكلة: ${report.errors[0]}`);
    }
  } catch (err) {
    console.error('[SPIDER TV] الفحص الداخلي وقع:', err && err.stack ? err.stack : err);
  } finally {
    checking = false;
  }
}

/**
 * كروت المباريات على نفس المؤقت، بقفل مشترك مع فحص البوستات.
 * الترتيب: كارت «بعد قليل» الأول (وقته حرج)، وبعده كارت اليوم.
 */
async function runFixturesTick() {
  if (checking || stopping) return;
  checking = true;
  try {
    const soon = await fixturesRun.runSoon({ trigger: 'schedule' });
    if (soon.posted > 0) {
      console.log(`[SPIDER TV] كارت «بعد قليل» اتنزل: ${soon.matches.join(' | ')}`);
    }
    for (const error of soon.errors || []) console.warn(`[SPIDER TV] كارت بعد قليل: ${error}`);

    const daily = await fixturesRun.runDaily({ trigger: 'schedule' });
    if (daily.posted) {
      console.log(`[SPIDER TV] كارت مباريات اليوم اتنزل (${daily.matches} ماتش).`);
    }
    for (const error of daily.errors || []) console.warn(`[SPIDER TV] كارت اليوم: ${error}`);
  } catch (err) {
    console.error('[SPIDER TV] وظيفة كروت المباريات وقعت:', err && err.stack ? err.stack : err);
  } finally {
    checking = false;
  }
}

async function keepAlive() {
  if (stopping) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    await fetch(KEEPALIVE_URL, {
      method: 'GET',
      signal: controller.signal,
      headers: { 'user-agent': 'SPIDER-TV/2.0 keepalive' },
    });
  } catch (err) {
    // الطلب نفسه هو الهدف: لو فشل مش مشكلة، المهم إن الاتصال خرج بره.
  } finally {
    clearTimeout(timer);
  }
}

const server = app.listen(PORT, () => {
  console.log(`[SPIDER TV] شغال على المنفذ ${PORT}`);
  console.log(`[SPIDER TV] التخزين: ${DATA_DIR}`);
  console.log(`[SPIDER TV] الفحص الداخلي: بيبص كل ${Math.round(TICK_MS / 1000)} ثانية، والمدة نفسها من اللوحة.`);

  // أول بصّة بعد شوية ثواني (عشان أول تشغيل يسجّل نقطة البداية بدري)، وبعدها كل TICK_MS.
  firstTimer = setTimeout(() => {
    runScheduledCheck();
    checkTimer = setInterval(runScheduledCheck, TICK_MS);
    if (checkTimer.unref) checkTimer.unref();
    // كروت المباريات على نفس النبض، بعد ما فحص البوستات ياخد أول لفة.
    fixturesTimer = setInterval(runFixturesTick, TICK_MS);
    if (fixturesTimer.unref) fixturesTimer.unref();
  }, FIRST_CHECK_MS);
  if (firstTimer.unref) firstTimer.unref();

  keepAliveTimer = setInterval(keepAlive, KEEPALIVE_MS);
  if (keepAliveTimer.unref) keepAliveTimer.unref();
});

function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[SPIDER TV] ${signal}: بوقف السيرفر...`);
  if (firstTimer) clearTimeout(firstTimer);
  if (checkTimer) clearInterval(checkTimer);
  if (fixturesTimer) clearInterval(fixturesTimer);
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  server.close(() => {});
  // لو فيه فحص شغال، بنديله فرصة يخلص عشان مايحصلش نشر مكرر بعد إعادة التشغيل.
  setTimeout(() => process.exit(0), checking ? 20000 : 0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (err) => {
  console.error('[SPIDER TV] وعد مرفوض من غير معالجة:', err && err.stack ? err.stack : err);
});

module.exports = { server };
