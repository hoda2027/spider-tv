'use strict';

/**
 * الفحص المجدول.
 *
 * Netlify بتنادي الفانكشن دي كل ٥ دقايق (من netlify.toml).
 * الفانكشن مش بتنشر على طول: بتقرا إعدادات لوحة التحكم الأول —
 * لو الفحص واقف، أو لسه الوقت بتاعه مجاش، بترجع فورًا من غير أي حاجة.
 *
 * يعني الجدول كل ٥ دقايق، والفحص الحقيقي كل ٥ / ١٠ / ١٥ / ٢٠ / ٢٥ / ٣٠
 * حسب اللي مختاره في اللوحة، من غير ما تعمل Deploy.
 */

const { connectLambda } = require('@netlify/blobs');
const feed = require('../../lib/feed.js');

exports.handler = async (event) => {
  try {
    if (event && event.blobs) {
      connectLambda(event);
    }

    // عدد البوستات والمدة بين الفحوصات بييجوا من إعدادات اللوحة.
    const report = await feed.runCheck({ trigger: 'schedule', budgetMs: 22000 });

    if (report.skipped) {
      console.log(`[feed-cron] اتخطى: ${report.skipped}`);
      return {
        statusCode: 200,
        body: JSON.stringify({ ok: true, skipped: report.skipped, nextDueAt: report.nextDueAt || null }),
      };
    }

    return {
      statusCode: 200,
      body: JSON.stringify({
        ok: Boolean(report.ok),
        firstRun: Boolean(report.firstRun),
        posted: report.postedCount || 0,
        pending: report.pendingAfter || 0,
        errors: report.errors || [],
      }),
    };
  } catch (err) {
    console.error('[feed-cron] وقع:', err && err.stack ? err.stack : err);
    return {
      statusCode: 500,
      body: JSON.stringify({ ok: false, error: err && err.message ? err.message : 'unknown' }),
    };
  }
};
