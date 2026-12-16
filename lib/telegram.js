'use strict';

/**
 * إرسال التحديثات لقناة تليجرام.
 * التوكن ومعرف القناة بييجوا من متغيرات البيئة فقط.
 * TELEGRAM_API_BASE اختياري: بيستخدم في الاختبار عشان نحط سيرفر وهمي مكان تليجرام.
 */

const API_BASE = (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
// القناة بقت تتحدد من لوحة التحكم. ده الاحتياطي لو الخانة فاضية.
const CHANNEL_ID = String(process.env.TELEGRAM_CHANNEL_ID || '').trim();
const TIMEOUT_MS = 10000;
const PHOTO_TIMEOUT_MS = 20000;
const MAX_MESSAGE = 4096;
const MAX_CAPTION = 1024;

/** التوكن هو الأساس. القناة بتيجي من اللوحة أو من المتغيرات. */
function isConfigured() {
  return Boolean(BOT_TOKEN);
}

function missingVars() {
  const missing = [];
  if (!BOT_TOKEN) missing.push('TELEGRAM_BOT_TOKEN');
  return missing;
}

/** القناة الاحتياطية من متغيرات البيئة. */
function envChannelId() {
  return String(CHANNEL_ID || '').trim();
}

function resolveChatId(chatId) {
  return String(chatId || '').trim() || envChannelId();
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

async function sendMessage(text, chatId) {
  const chat_id = resolveChatId(chatId);
  if (!chat_id) {
    return { ok: false, error: 'مفيش قناة تليجرام محددة. حطها في اللوحة أو في TELEGRAM_CHANNEL_ID.' };
  }
  return callApi(
    'sendMessage',
    {
      chat_id,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: false,
    },
    TIMEOUT_MS
  );
}

/** بوست بصورة (رابط عام) + كابشن HTML. */
async function sendPhoto(photoUrl, caption, chatId) {
  const chat_id = resolveChatId(chatId);
  if (!chat_id) {
    return { ok: false, error: 'مفيش قناة تليجرام محددة. حطها في اللوحة أو في TELEGRAM_CHANNEL_ID.' };
  }
  return callApi(
    'sendPhoto',
    {
      chat_id,
      photo: photoUrl,
      caption,
      parse_mode: 'HTML',
    },
    PHOTO_TIMEOUT_MS
  );
}

/**
 * رفع صورة من الملفات (كارت الإعلان) + كابشن HTML.
 * sendPhoto بالرابط مش بتنفع هنا لأن الكارت بيتولد في السيرفر مش على النت.
 */
async function sendPhotoFile(buffer, filename, caption, chatId) {
  const chat_id = resolveChatId(chatId);
  if (!chat_id) {
    return { ok: false, error: 'مفيش قناة تليجرام محددة. حطها في اللوحة أو في TELEGRAM_CHANNEL_ID.' };
  }
  if (!isConfigured()) {
    return { ok: false, error: `إعدادات تليجرام ناقصة (${missingVars().join(' و ')})` };
  }

  const form = new FormData();
  form.append('chat_id', chat_id);
  form.append('caption', caption);
  form.append('parse_mode', 'HTML');
  form.append('photo', new Blob([buffer], { type: 'image/jpeg' }), filename || 'card.jpg');

  const url = `${API_BASE}/bot${BOT_TOKEN}/sendPhoto`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PHOTO_TIMEOUT_MS);

  try {
    const response = await fetch(url, { method: 'POST', body: form, signal: controller.signal });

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
    return { ok: false, error: err && err.message ? err.message : 'فشل رفع الصورة لتليجرام' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * إرسال أكتر من صورة في بوست واحد (ألبوم) + كابشن على أول صورة.
 * بيستخدم لما الكارت يطلع أكتر من صفحة.
 */
async function sendMediaGroup(buffers, caption, chatId) {
  const chat_id = resolveChatId(chatId);
  if (!chat_id) {
    return { ok: false, error: 'مفيش قناة تليجرام محددة. حطها في اللوحة أو في TELEGRAM_CHANNEL_ID.' };
  }
  if (!isConfigured()) {
    return { ok: false, error: `إعدادات تليجرام ناقصة (${missingVars().join(' و ')})` };
  }
  const list = Array.isArray(buffers) ? buffers.filter((item) => Buffer.isBuffer(item) && item.length) : [];
  if (!list.length) return { ok: false, error: 'مفيش صور تتبعت' };

  const form = new FormData();
  form.append('chat_id', chat_id);
  const media = list.map((_, index) => ({
    type: 'photo',
    media: `attach://photo${index}`,
    ...(index === 0 ? { caption, parse_mode: 'HTML' } : {}),
  }));
  form.append('media', JSON.stringify(media));
  list.forEach((buffer, index) => {
    form.append(`photo${index}`, new Blob([buffer], { type: 'image/jpeg' }), `card-${index + 1}.jpg`);
  });

  const url = `${API_BASE}/bot${BOT_TOKEN}/sendMediaGroup`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PHOTO_TIMEOUT_MS * 2);

  try {
    const response = await fetch(url, { method: 'POST', body: form, signal: controller.signal });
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
    const first = Array.isArray(payloadResult.result) ? payloadResult.result[0] : payloadResult.result;
    return { ok: true, messageId: first && first.message_id };
  } catch (err) {
    if (err && err.name === 'AbortError') return { ok: false, error: 'تليجرام ماردش في الوقت المحدد' };
    return { ok: false, error: err && err.message ? err.message : 'فشل رفع صور الألبوم لتليجرام' };
  } finally {
    clearTimeout(timer);
  }
}

async function publishUpdate(update, siteUrl, chatId) {
  return sendMessage(buildMessage(update, siteUrl), chatId);
}

module.exports = {
  MAX_MESSAGE,
  MAX_CAPTION,
  isConfigured,
  missingVars,
  envChannelId,
  resolveChatId,
  escapeHtml,
  buildMessage,
  callApi,
  sendMessage,
  sendPhoto,
  sendPhotoFile,
  sendMediaGroup,
  publishUpdate,
};
