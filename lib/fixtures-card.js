'use strict';

/**
 * واجهة رسمة كروت المباريات — نقطة التبديل الوحيدة.
 *
 * الملف ده مش فيه رسم. هو بيدوّر على ملف التنفيذ الحقيقي اللي جاي من التصميم
 * وبيستخدمه. يعني لما باكدج التصميم يوصل، بيتحط ملف واحد اسمه
 * `lib/fixtures-card.impl.js` (أو مسار في متغير FIXTURES_CARD_IMPL) وبس —
 * مفيش أي تعديل في أي ملف تاني.
 *
 * عقد التنفيذ اللي ملف التنفيذ لازم يوفره:
 *
 *   module.exports = {
 *     renderDaily({ matches, dateLabel, channel, siteUrl }) => Buffer (JPEG/PNG)
 *     renderSoon({ match, channel, siteUrl })            => Buffer (JPEG/PNG)
 *   }
 *
 * - matches: [{ home, away, homeCrest, awayCrest, timeLabel, channelLabel,
 *               competition, round, commentator, commentatorKnown }]
 * - match: نفس الشكل، لماتش واحد.
 * - أي رمي استثناء من التنفيذ معناه «الكارت مش اتولد» واللي بينادي بيتعامل معاه
 *   كفشل عادي (تحذير + إعادة محاولة)، وعمره ما بيوقف باقي الشغل.
 *
 * طول ما مفيش ملف تنفيذ، isReady() بترجّع false والبوت بيقول في اللوحة إن
 * الكارت مش متاح، ومبيبعتش كارت فاضي أبدًا.
 */

const path = require('path');

let impl = null;
let tried = false;
let loadError = '';

function implPath() {
  const fromEnv = String(process.env.FIXTURES_CARD_IMPL || '').trim();
  if (fromEnv) return path.isAbsolute(fromEnv) ? fromEnv : path.join(__dirname, fromEnv);
  return path.join(__dirname, 'fixtures-card.impl.js');
}

function load() {
  if (tried) return impl;
  tried = true;
  const target = implPath();
  try {
    // eslint-disable-next-line global-require, import/no-dynamic-require
    const loaded = require(target);
    if (loaded && typeof loaded.renderDaily === 'function' && typeof loaded.renderSoon === 'function') {
      impl = loaded;
    } else {
      loadError = 'ملف الرسمة موجود بس مش مصدّر renderDaily و renderSoon';
    }
  } catch (err) {
    loadError = err && err.code === 'MODULE_NOT_FOUND' ? 'ملف الرسمة لسه ماوصلش' : err && err.message;
  }
  return impl;
}

function isReady() {
  return Boolean(load());
}

function status() {
  load();
  return { ready: Boolean(impl), error: impl ? '' : loadError, path: implPath() };
}

function renderDaily(input) {
  const renderer = load();
  if (!renderer) throw new Error(`رسمة كارت المباريات مش متاحة (${loadError})`);
  return renderer.renderDaily(input || {});
}

function renderSoon(input) {
  const renderer = load();
  if (!renderer) throw new Error(`رسمة كارت المباريات مش متاحة (${loadError})`);
  return renderer.renderSoon(input || {});
}

module.exports = { isReady, status, renderDaily, renderSoon, implPath };
