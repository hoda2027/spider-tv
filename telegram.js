'use strict';

/**
 * إرسال التحديثات لقناة تليجرام.
 * التوكن ومعرف القناة بييجوا من متغيرات البيئة فقط.
 * TELEGRAM_API_BASE اختياري: بيستخدم في الاختبار عشان نحط سيرفر وهمي مكان تليجرام.
 */

const API_BASE = (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CHANNEL_ID = process.env.TELEGRAM_CHANNEL_ID || '';
const TIMEOUT_MS = 10000;
const MAX_MESSAGE = 4096;

function isConfigured() {
  return Boolean(BOT_TOKEN && CHANNEL_ID);
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>]/g, (c) => {
    if (c === '&') return '&amp;';
    if (c === '<') return '&lt;';
    return '&gt;';
  });
}

function buildMessage(update, siteUrl) {
  const header = '🕷️ <b>تحديث جديد من SPIDER TV</b>';
  const title = escapeHtml(update.title);
  const footer = siteUrl ? `\n\n🔗 ${escapeHtml(siteUrl)}` : '';
  const room = MAX_MESSAGE - header.length - title.length - footer.length - 16;
  let body = escapeHtml(update.body || '');
  if (body.length > Math.max(0, room)) {
    body = `${body.slice(0, Math.max(0, room - 1)).trimEnd()}…`;
  }
  return `${header}\n\n<b>${title}</b>\n\n${body}${footer}`;
}

async function sendMessage(text) {
  if (!isConfigured()) {
    return {
      ok: false,
      error: 'إعدادات تليجرام ناقصة (TELEGRAM_BOT_TOKEN أو TELEGRAM_CHANNEL_ID)',
    };
  }

  const url = `${API_BASE}/bot${BOT_TOKEN}/sendMessage`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: CHANNEL_ID,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: false,
      }),
      signal: controller.signal,
    });

    let payload = null;
    try {
      payload = await response.json();
    } catch (err) {
      payload = null;
    }

    if (!response.ok || !payload || payload.ok !== true) {
      const description = payload && payload.description ? payload.description : `HTTP ${response.status}`;
      return { ok: false, error: String(description) };
    }

    return { ok: true, messageId: payload.result && payload.result.message_id };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return { ok: false, error: 'تليجرام ماردش في الوقت المحدد' };
    }
    return { ok: false, error: err && err.message ? err.message : 'فشل الاتصال بتليجرام' };
  } finally {
    clearTimeout(timer);
  }
}

async function publishUpdate(update, siteUrl) {
  return sendMessage(buildMessage(update, siteUrl));
}

module.exports = { isConfigured, buildMessage, sendMessage, publishUpdate };
