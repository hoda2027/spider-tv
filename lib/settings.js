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
 */

const { getStore } = require('./blobs');

const STORE_NAME = 'spider-tv-feed';
const SETTINGS_KEY = 'settings';

const INTERVAL_CHOICES = [5, 10, 15, 20, 25, 30];
const POSTS_CHOICES = [1, 2, 3, 5, 8, 10];

const DEFAULTS = {
  m3uUrl: '',
  intervalMinutes: 10,
  postsPerRun: 5,
  paused: false,
};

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
  getSettings,
  saveSettings,
  normalize,
};
