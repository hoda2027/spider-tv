'use strict';

/**
 * التنفيذ الحقيقي لرسمة كروت المباريات (canvas في Node — من غير متصفح).
 *
 * الواجهة اللي lib/fixtures-card.js بينادي عليها:
 *   renderDaily({ matches, dateLabel }) => [Buffer, ...]  (صورة لكل صفحة)
 *   renderSoon({ match, dateLabel })    => [Buffer]
 */

const daily = require('./cards/daily');
const match = require('./cards/match');
const theme = require('./cards/theme');

function renderDaily(input) {
  const data = input || {};
  theme.ensureFonts();
  return daily.render({
    matches: data.matches || [],
    dateLabel: data.dateLabel || { main: '', sub: 'بتوقيت القاهرة' },
  });
}

function renderSoon(input) {
  const data = input || {};
  theme.ensureFonts();
  return match.render({
    match: data.match || {},
    dateLabel: data.dateLabel || { main: '', sub: 'بتوقيت القاهرة' },
  });
}

module.exports = { renderDaily, renderSoon };
