const { connectLambda } = require('@netlify/blobs');
const feed = require('../../lib/feed.js');

exports.handler = async (event) => {
  try {
    if (event && event.blobs) {
      connectLambda(event);
    }
    console.log('[feed-cron] blobs context:', event && event.blobs ? 'yes' : 'no');
    const r = await feed.runCheck({ trigger: 'schedule', maxPosts: 5, budgetMs: 22000 });
    return { statusCode: 200, body: JSON.stringify({ ok: !!(r && r.ok), posted: (r && r.postedCount) || 0 }) };
  } catch (e) {
    return { statusCode: 500, body: JSON.stringify({ ok: false, error: e && e.message ? e.message : 'unknown' }) };
  }
};
