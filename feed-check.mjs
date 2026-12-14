import feedModule from '../../lib/feed.js';

/**
 * الفحص التلقائي لسيرفر سبايدر.
 * Netlify بينادي الفانكشن دي كل نص ساعة (UTC) وهي اللي بتنشر أي جديد على القناة.
 *
 * ملاحظة: الفانكشن المجدولة مبتتناداش من رابط (URL)، عشان كده زرار
 * "افحص دلوقتي" في لوحة التحكم بينادي نفس الكود من جوه الموقع مباشرة.
 */

const feed = feedModule && feedModule.runCheck ? feedModule : feedModule.default;

// كل نص ساعة. حد التنفيذ للفانكشن المجدولة على Netlify ٣٠ ثانية، عشان كده الميزانية ٢٢ ثانية.
export const config = {
  schedule: '*/30 * * * *',
};

export default async function handler() {
  const startedAt = Date.now();
  try {
    const report = await feed.runCheck({
      trigger: 'schedule',
      maxPosts: 5,
      budgetMs: 22000,
    });

    console.log(
      `[SPIDER TV feed] الفحص المجدول خلص في ${Date.now() - startedAt}ms — اتنشر ${report.postedCount || 0}، طابور ${report.pendingAfter || 0}.`
    );

    return new Response(
      JSON.stringify({
        ok: Boolean(report.ok),
        firstRun: Boolean(report.firstRun),
        posted: report.postedCount || 0,
        pending: report.pendingAfter || 0,
        errors: report.errors || [],
        warnings: report.warnings || [],
      }),
      { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } }
    );
  } catch (err) {
    console.error('[SPIDER TV feed] الفحص المجدول وقع:', err && err.stack ? err.stack : err);
    return new Response(JSON.stringify({ ok: false, error: err && err.message ? err.message : 'unknown' }), {
      status: 500,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
}
