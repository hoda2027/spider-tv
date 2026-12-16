'use strict';

/**
 * كابشن كروت المباريات.
 *
 * الشكل اتفق عليه مع صاحب القناة، وأي تعديل في الكلام هنا بس:
 *
 *   مباريات اليوم · الخميس ١٧ ديسمبر
 *   🕐 بتوقيت القاهرة
 *   📡 بمختلف الجودات
 *   تابعنا على @SPIDERM2026
 *   💪 التقطيع عندنا إشاعة
 *
 * التاريخ بيتولد من تاريخ اليوم نفسه، والقناة بتيجي من إعداد اللوحة.
 */

const MAX_CAPTION = 1024;

const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const MONTHS = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
];

const AR_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];

/** أرقام عربية-هندية، زي ما بيكتبها صاحب القناة. */
function arabicDigits(value) {
  return String(value == null ? '' : value).replace(/\d/g, (digit) => AR_DIGITS[Number(digit)]);
}

/** يوم وشهر بالعربي من تاريخ YYYY-MM-DD. */
function dateLabel(isoDate) {
  const match = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  const weekday = WEEKDAYS[date.getUTCDay()] || '';
  const monthName = MONTHS[month - 1] || '';
  return `${weekday} ${arabicDigits(day)} ${monthName}`;
}

/**
 * تاريخ الكارت نفسه: السطر الأساسي (يوم + رقم + شهر + سنة) والجزء الباهت.
 * الكارت بيكتب الأرقام لاتيني زي تصميم الباكدج، والكابشن بيكتبها عربي-هندي.
 */
function titleDate(isoDate, options) {
  const latin = Boolean(options && options.latin);
  const digits = latin ? (value) => String(value) : arabicDigits;
  const label = latin ? dateLabel(isoDate).replace(/[٠-٩]/g, (digit) => String(AR_DIGITS.indexOf(digit))) : dateLabel(isoDate);
  const year = String(isoDate || '').slice(0, 4);
  return {
    main: `${label}${year ? ` ${digits(year)}` : ''}`.trim(),
    sub: 'بتوقيت القاهرة',
  };
}

const QUALITY_LINE = '📡 بمختلف الجودات';
const SLOGAN_LINE = '💪 التقطيع عندنا إشاعة';

function channelLine(handle) {
  const clean = String(handle || '').trim();
  return clean ? `تابعنا على ${clean}` : '';
}

/** كابشن كارت اليوم. */
function dailyCaption(isoDate, handle) {
  const label = dateLabel(isoDate);
  const lines = [`📺 مباريات اليوم${label ? ` · ${label}` : ''}`, '🕐 بتوقيت القاهرة', QUALITY_LINE];
  const follow = channelLine(handle);
  if (follow) lines.push(follow);
  lines.push(SLOGAN_LINE);
  const caption = lines.join('\n');
  return caption.length > MAX_CAPTION ? `${caption.slice(0, MAX_CAPTION - 1)}…` : caption;
}

/** كابشن كارت «تشاهدون بعد قليل» لماتش واحد. */
function soonCaption(match, handle) {
  const home = String((match && match.home) || '').trim();
  const away = String((match && match.away) || '').trim();
  const time = String((match && match.timeLabel) || '').trim();
  const channel = String((match && match.channelLabel) || '').trim();

  const lines = [`📺 تشاهدون بعد قليل · ${home} × ${away}`];
  if (time) lines.push(`🕐 ${time} بتوقيت القاهرة`);
  lines.push(channel ? `📡 ${channel}` : QUALITY_LINE);
  const follow = channelLine(handle);
  if (follow) lines.push(follow);
  lines.push(SLOGAN_LINE);

  const caption = lines.join('\n');
  return caption.length > MAX_CAPTION ? `${caption.slice(0, MAX_CAPTION - 1)}…` : caption;
}

module.exports = {
  MAX_CAPTION,
  WEEKDAYS,
  MONTHS,
  arabicDigits,
  dateLabel,
  titleDate,
  dailyCaption,
  soonCaption,
};
