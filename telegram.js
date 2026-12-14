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
const PHOTO_TIMEOUT_MS = 20000;
const MAX_MESSAGE = 4096;
const MAX_CAPTION = 1024;

function isConfigured() {
  return Boolean(BOT_TOKEN && CHANNEL_ID);
}

function missingVars() {
  const missing = [];
  if (!BOT_TOKEN) missing.push('TELEGRAM_BOT_TOKEN');
  if (!CHANNEL_ID) missing.push('TELEGRAM_CHANNEL_ID');
  return missing;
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

/**
 * النداء الأساسي لتليجرام. بيرجّع { ok, messageId } أو { ok:false, error }.
 * بيرمي الأخطاء لأعلى على شكل نتيجة، عشان الفانكشن ماتقعش.
 */
async function callApi(method, payload, timeoutMs) {
  if (!isConfigured()) {
    return {
      ok: false,
      error: `إعدادات تليجرام ناقصة (${missingVars().join(' و ')})`,
    };
  }

  const url = `${API_BASE}/bot${BOT_TOKEN}/${method}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    let payloadResult = null;
    try {
      payloadResult = await response.json();
    } catch (err) {
      payloadResult = null;
    }

    if (!response.ok || !payloadResult || payloadResult.ok !== true) {
      const description =
        payloadResult && payloadResult.description ? payloadResult.description : `HTTP ${response.status}`;
      return { ok: false, error: String(description) };
    }

    return { ok: true, messageId: payloadResult.result && payloadResult.result.message_id };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return { ok: false, error: 'تليجرام ماردش في الوقت المحدد' };
    }
    return { ok: false, error: err && err.message ? err.message : 'فشل الاتصال بتليجرام' };
  } finally {
    clearTimeout(timer);
  }
}

async function sendMessage(text) {
  return callApi(
    'sendMessage',
    {
      chat_id: CHANNEL_ID,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: false,
    },
    TIMEOUT_MS
  );
}

/** بوست بصورة (رابط عام) + كابشن HTML. */
async function sendPhoto(photoUrl, caption) {
  return callApi(
    'sendPhoto',
    {
      chat_id: CHANNEL_ID,
      photo: photoUrl,
      caption,
      parse_mode: 'HTML',
    },
    PHOTO_TIMEOUT_MS
  );
}

async function publishUpdate(update, siteUrl) {
  return sendMessage(buildMessage(update, siteUrl));
}

module.exports = {
  MAX_MESSAGE,
  MAX_CAPTION,
  isConfigured,
  missingVars,
  escapeHtml,
  buildMessage,
  callApi,
  sendMessage,
  sendPhoto,
  publishUpdate,
};
