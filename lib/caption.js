'use strict';

/**
 * نص الإعلان اللي بينزل على القناة.
 *
 * الشكل اتفق عليه مع صاحب القناة، وأي تعديل في الكلام هنا هو اللي بيتغيّر،
 * مش في أي مكان تاني:
 *
 *   📺 تشاهدون  📺 على💪 SPIDER_TV💪
 *
 *   مسلسل  📸 اسم المسلسل  📷
 *
 *   الحلقه 13
 *
 *   الموسم 2
 *
 *    الدوله مصر
 *
 *   داخل كتوجري
 *   📁 AR SERIES 📂
 *   قصة مسلسل:
 *   ...
 *
 *   🔥سبايدر مدمر التحديثات 🔥
 *   💪سبايدر اسرع تحديثات في مصر 💪
 *
 * كل القيم بتيجي من بيانات السيرفر (الصورة، القصة، الموسم، الدولة، التصنيف، النوع).
 * لو قيمة مش موجودة في السيرفر، سطرها بيتشال — مفيش أي قيمة بتتكتب بالإيد.
 */

const MAX_CAPTION = 1024;

const HEADER = '📺 تشاهدون  📺 على💪 SPIDER_TV💪';
const FOOTER = ['🔥سبايدر مدمر التحديثات 🔥', '💪سبايدر اسرع تحديثات في مصر 💪'].join('\n');

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>]/g, (c) => {
    if (c === '&') return '&amp;';
    if (c === '<') return '&lt;';
    return '&gt;';
  });
}

function oneLine(value) {
  return String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * سطر النوع: اسم العمل بين كاميرتين، زي «فلم  📸 Vitoria  📷».
 * لو الاسم مش موجود، بيفضل الشكل القديم بكاميرتين فاضيتين.
 */
function kindLine(label, name) {
  const clean = oneLine(name);
  if (clean) return `${label}  📸 ${escapeHtml(clean)}  📷`;
  return `${label}  📸   📷`;
}

/**
 * سطر الحلقات.
 *   حلقة واحدة            => "13"
 *   أكتر من حلقة مع بعض    => "من الحلقه 11 الى 13"
 */
function episodesValue(from, to) {
  const start = Number(from) || 0;
  const end = Number(to) || 0;
  if (start > 0 && end > start) return `من الحلقه ${start} الى ${end}`;
  if (end > 0) return String(end);
  if (start > 0) return String(start);
  return '';
}

/** يبني الكابشن كله من بلوكات، وبيقطع القصة لو زادت عن حد تليجرام. */
function assemble(blocks, storyLabel, story, tight) {
  const storyText = oneLine(story);
  const sep = tight ? 1 : 2;

  const build = (plot) => {
    const parts = [HEADER, ...blocks];
    if (plot) {
      const block = `${storyLabel}\n${plot}`;
      if (tight) parts[parts.length - 1] = `${parts[parts.length - 1]}\n${block}`;
      else parts.push(block);
    }
    parts.push(FOOTER);
    return parts.join('\n\n');
  };

  const caption = build(storyText);
  if (caption.length <= MAX_CAPTION) return caption;

  // القصة هي الطويلة عادةً — بنقصها هي بس، وباقي الإعلان بيفضل زي ما هو.
  const room = MAX_CAPTION - build('').length - sep - storyLabel.length - 1 - 1;
  if (room < 40) {
    return `${caption.slice(0, MAX_CAPTION - 1).replace(/&[a-zA-Z#0-9]{0,5}$/, '')}…`;
  }
  let plot = storyText.slice(0, room).trimEnd();
  const cut = plot.lastIndexOf(' ');
  if (cut > room * 0.6) plot = plot.slice(0, cut);
  const shortened = build(`${plot}…`);
  if (shortened.length > MAX_CAPTION) {
    return `${shortened.slice(0, MAX_CAPTION - 1).replace(/&[a-zA-Z#0-9]{0,5}$/, '')}…`;
  }
  return shortened;
}

/**
 * إعلان مسلسل.
 * data: { episodeFrom, episodeTo, season, country, category, story }
 */
function seriesCaption(data) {
  const d = data || {};
  const blocks = [kindLine('مسلسل', d.name)];

  // حلقة واحدة => "الحلقه 13" — أكتر من حلقة => "من الحلقه 11 الى 13"
  const from = Number(d.episodeFrom) || 0;
  const to = Number(d.episodeTo) || Number(d.episodeNum) || 0;
  if (from > 0 && to > from) blocks.push(`من الحلقه ${from} الى ${to}`);
  else if (to > 0) blocks.push(`الحلقه ${to}`);
  else if (from > 0) blocks.push(`الحلقه ${from}`);

  const season = oneLine(d.season);
  if (season) blocks.push(`الموسم ${escapeHtml(season)}`);

  const country = oneLine(d.country);
  if (country) blocks.push(` الدوله ${escapeHtml(country)}`);

  const category = oneLine(d.category);
  blocks.push(['داخل كتوجري', category ? `📁 ${escapeHtml(category)} 📂` : '📁    📂'].join('\n'));

  return assemble(blocks, 'قصة مسلسل:', d.story, true);
}

/**
 * إعلان فلم.
 * data: { genre, country, category, story }
 */
function movieCaption(data) {
  const d = data || {};
  const blocks = [kindLine('فلم', d.name)];

  const genre = oneLine(d.genre);
  if (genre) blocks.push(`النوع ${escapeHtml(genre)}`);

  const country = oneLine(d.country);
  if (country) blocks.push(` الدوله ${escapeHtml(country)}`);

  const category = oneLine(d.category);
  blocks.push(['داخل كتوجري', category ? `📁 ${escapeHtml(category)} 📂` : '📁    📂'].join('\n'));

  return assemble(blocks, 'قصة الفلم :', d.story, false);
}

function buildCaption(item) {
  const data = item || {};
  if (data.kind === 'movie') return movieCaption(data);
  return seriesCaption(data);
}

module.exports = {
  MAX_CAPTION,
  HEADER,
  FOOTER,
  escapeHtml,
  oneLine,
  kindLine,
  episodesValue,
  buildCaption,
  seriesCaption,
  movieCaption,
};
