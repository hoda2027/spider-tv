'use strict';

/**
 * كارت «تشاهدون بعد قليل» لماتش واحد — بنفس هوية كارت اليوم.
 *
 * الترتيب: عنوان، التاريخ، شارة الدور، الفريقين بشعاراتهم، صندوق الموعد،
 * وبعده صفوف (البطولة / الملعب / المعلق / القناة الناقلة)، وبعدهم الفوتر.
 */

const theme = require('./theme');
const crests = require('./crests');

const H = 1350;
const FOOT_OFFSET = 184;

function drawStage(ctx, stage, y) {
  if (!stage) return y;
  const width = theme.measure(ctx, stage, 25, 900) + 48;
  theme.roundRect(ctx, (theme.W - width) / 2, y + 22, width, 42, 22);
  ctx.fillStyle = 'rgba(12,42,26,0.90)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(62,205,124,0.50)';
  ctx.lineWidth = 1;
  ctx.stroke();
  theme.text(ctx, stage, theme.W / 2, y + 51, {
    size: 25,
    weight: 900,
    color: '#d9ffe7',
    align: 'center',
  });
  return y + 68;
}

async function drawClub(ctx, side, centerX, y, image) {
  const boxW = 200;
  const boxX = centerX - boxW / 2;

  if (image) {
    theme.roundRect(ctx, boxX, y, boxW, boxW, 20);
    ctx.fillStyle = 'rgba(255,255,255,0.055)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(150,255,195,0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.drawImage(image, boxX + 17, y + 17, 166, 166);
  }

  const name = String(side.name || '');
  const size = name.length > 15 ? 30 : 40;
  const lines = [name];
  if (name.length > 26) {
    // اسم طويل: بنقصّه على سطرين عند أقرب مسافة
    const words = name.split(' ');
    let first = '';
    let second = '';
    for (const word of words) {
      if (!first || theme.measure(ctx, `${first} ${word}`, size, 900) < 330) first = first ? `${first} ${word}` : word;
      else second = second ? `${second} ${word}` : word;
    }
    lines.length = 0;
    lines.push(first);
    if (second) lines.push(second);
  }

  let textY = y + boxW + 34;
  for (const line of lines) {
    theme.text(ctx, line, centerX, textY, { size, weight: 900, color: '#f4fff8', align: 'center' });
    textY += size * 1.16;
  }
}

function drawTimeBox(ctx, match, y) {
  const width = 452;
  const x = (theme.W - width) / 2;
  const height = 96;
  theme.roundRect(ctx, x, y, width, height, 14);
  ctx.fillStyle = 'rgba(10,32,20,0.86)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(62,210,124,0.45)';
  ctx.lineWidth = 1;
  ctx.stroke();

  theme.text(ctx, 'موعد المباراة', theme.W / 2, y + 26, {
    size: 16,
    weight: 700,
    color: '#8fae9d',
    align: 'center',
  });

  const [tn, td] = theme.time12(match.time);
  const timeW = theme.measure(ctx, tn, 66, 900);
  const suffixW = theme.measure(ctx, td, 26, 800);
  const totalW = timeW + 10 + suffixW;
  const startX = theme.W / 2 - totalW / 2;
  theme.text(ctx, tn, startX + timeW, y + 84, { size: 66, weight: 900, color: theme.C.gold, align: 'right', dir: 'ltr' });
  theme.text(ctx, td, startX + timeW + 10 + suffixW, y + 84, { size: 26, weight: 800, color: '#e9d39a', align: 'right' });
  return y + height;
}

function drawRows(ctx, rows, y) {
  if (!rows.length) return y;
  const x = 40 + 16;
  const width = theme.W - 2 * (40 + 16);
  const height = 16 + rows.length * 56;
  theme.roundRect(ctx, x, y, width, height, 12);
  const g = ctx.createLinearGradient(0, y, 0, y + height);
  g.addColorStop(0, 'rgba(12,42,26,0.95)');
  g.addColorStop(1, 'rgba(6,16,11,0.98)');
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = 'rgba(62,205,124,0.30)';
  ctx.lineWidth = 1;
  ctx.stroke();

  let rowY = y + 6;
  rows.forEach((row, index) => {
    if (index > 0) {
      ctx.fillStyle = 'rgba(120,225,165,0.12)';
      ctx.fillRect(x + 28, rowY, width - 56, 1);
    }
    theme.text(ctx, row.label, x + width - 28, rowY + 36, { size: 21, weight: 800, color: theme.C.green });
    ctx.fillStyle = 'rgba(62,205,124,0.28)';
    ctx.fillRect(x + width - 28 - 196 - 14, rowY + 15, 1, 26);
    theme.text(ctx, row.value, x + width - 28 - 196 - 14 - 14, rowY + 38, {
      size: row.long ? 22 : 26,
      weight: 700,
      color: '#eafff1',
    });
    rowY += 56;
  });
  return y + height;
}

function channelCell(channel) {
  const ch = theme.channelLabel(channel);
  if (ch.none) return { text: 'غير معلن', long: false };
  if (ch.extra) return { text: `${ch.text} اكسترا`, long: false };
  if (ch.kass) return { text: ch.text, long: false };
  return { text: ch.text, long: false };
}

/**
 * input: { match: {home, away, homeCrest, awayCrest, time, competition, round,
 *                  venue, channel, commentator, stage}, dateLabel }
 * بترجّع مصفوفة فيها صورة واحدة.
 */
async function render(input) {
  const data = input || {};
  const match = data.match || {};
  const assets = await theme.loadAssets();
  const dateLabel = data.dateLabel || { main: '', sub: 'بتوقيت القاهرة' };

  const { canvas, ctx } = theme.createPage(H);
  theme.drawBackground(ctx, H);
  theme.drawArt(ctx, H, assets);
  theme.drawWatermarkText(ctx, H);
  theme.drawHeader(ctx, assets, 1, 1);
  theme.drawTitle(ctx, 'تشاهدون بعد قليل', dateLabel.main, dateLabel.sub);
  theme.drawRule(ctx, 296);

  let y = 330;
  y = drawStage(ctx, String(match.stage || '').trim(), y);

  const [homeImage, awayImage] = await Promise.all([
    crests.crest(match.home, match.homeCrest),
    crests.crest(match.away, match.awayCrest),
  ]);

  const clubW = 352;
  const gap = 20;
  const totalW = clubW * 2 + gap;
  const rightX = theme.W / 2 + totalW / 2 - clubW / 2;
  const leftX = theme.W / 2 - totalW / 2 + clubW / 2;
  const clubsY = y + 6;

  await drawClub(ctx, { name: match.home }, rightX, clubsY, homeImage);
  await drawClub(ctx, { name: match.away }, leftX, clubsY, awayImage);
  theme.text(ctx, '×', theme.W / 2, clubsY + 122, {
    size: 50,
    weight: 900,
    color: '#4f7f66',
    align: 'center',
  });

  const afterClubs = clubsY + 200 + 100;
  const timeBottom = drawTimeBox(ctx, match, afterClubs);

  const rows = [];
  const competition = String(match.competition || '').trim();
  if (competition) rows.push({ label: 'البطولة', value: competition, long: competition.length > 34 });
  const venue = String(match.venue || '').trim();
  if (venue) rows.push({ label: 'الملعب', value: venue, long: venue.length > 34 });
  const commentator = String(match.commentator || '').trim();
  if (commentator && commentator !== 'لم يعلن بعد') {
    rows.push({ label: 'المعلق', value: commentator, long: false });
  }
  const channel = channelCell(match.channel);
  rows.push({ label: 'القناة الناقلة', value: channel.text, long: false });

  drawRows(ctx, rows, timeBottom + 34);

  theme.drawFooter(ctx, H, assets);
  return [canvas.toBuffer('image/jpeg', 92)];
}

module.exports = { render, H, FOOT_OFFSET };
