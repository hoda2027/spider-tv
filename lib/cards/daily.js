'use strict';

/**
 * كارت مباريات اليوم: تجميع الماتشات تحت بطولاتها، تقسيم على صفحات بنفس قاعدة
 * التصميم (أقل عدد صفحات، وبعدين أطول صفحة أقل ما يمكن، والفصل بين ماتشين
 * مش بين عنوان بطولة وأول ماتش فيها)، ورسم الصفحات بـ canvas.
 */

const theme = require('./theme');
const crests = require('./crests');

const HDR_H = 306;
const COMP_H = 62;
const ROW_H = 84;
const FOOT_H = 150;
const PAD = 34;
const GAPB = 48;
const CAP = 1860;
const MIN_H = 1350;
const NOT_ANNOUNCED = 'لم يعلن بعد';

/* ------------------------------ التجميع ------------------------------ */

/** لستة مسطحة => [{name, round, matches: []}] بترتيب أول ظهور. */
function groupByCompetition(matches) {
  const order = [];
  const map = new Map();
  for (const match of Array.isArray(matches) ? matches : []) {
    const name = String(match.competition || '').trim() || 'مباريات';
    const round = String(match.round || '').trim();
    if (!map.has(name)) {
      map.set(name, { name, round, matches: [] });
      order.push(name);
    }
    const group = map.get(name);
    if (!group.round && round) group.round = round;
    group.matches.push(match);
  }
  return order.map((name) => map.get(name));
}

/* ------------------------------ التقسيم ------------------------------ */

function atomsOf(comps) {
  const atoms = [];
  comps.forEach((comp, ci) => {
    atoms.push({ kind: 'head', ci });
    comp.matches.forEach((match) => atoms.push({ kind: 'row', ci, match }));
  });
  return atoms;
}

function segmentsFor(atoms, lo, hi) {
  const segs = [];
  for (let i = lo; i < hi; i += 1) {
    const atom = atoms[i];
    const comp = atom.comp;
    if (atom.kind === 'head') segs.push({ comp, rows: [] });
    else {
      if (!segs.length || segs[segs.length - 1].comp !== comp) segs.push({ comp, rows: [] });
      segs[segs.length - 1].rows.push(atom.match);
    }
  }
  return segs;
}

function pageHeight(segs) {
  const content = segs.reduce((sum, seg) => sum + COMP_H + seg.rows.length * ROW_H, 0);
  return Math.max(MIN_H, HDR_H + content + FOOT_H + PAD + GAPB);
}

/** نفس قاعدة التصميم: أقل عدد صفحات، وبعدها توازن الارتفاعات. */
function paginate(comps) {
  const atoms = [];
  comps.forEach((comp, ci) => {
    atoms.push({ kind: 'head', ci, comp });
    comp.matches.forEach((match) => atoms.push({ kind: 'row', ci, comp, match }));
  });
  const n = atoms.length;
  if (!n) return [[]];

  // أماكن القطع المسموحة: مش بين عنوان بطولة وأول ماتش فيها
  const legal = [];
  for (let i = 1; i < n; i += 1) {
    if (atoms[i].kind === 'head') legal.push(i);
    else {
      const prev = atoms[i - 1];
      if (prev.kind === 'row' || prev.ci !== atoms[i].ci) legal.push(i);
    }
  }
  const positions = [0, ...legal, n];
  const heightFor = (a, b) => pageHeight(segmentsFor(atoms, positions[a], positions[b]));

  const m = positions.length - 1;
  const best = new Map();
  for (let b = 1; b <= m; b += 1) {
    const h = heightFor(0, b);
    if (h <= CAP) best.set(`1:${b}`, { h, sq: h * h, prev: 0 });
  }
  let pagesUsed = 1;
  while (!best.has(`${pagesUsed}:${m}`) && pagesUsed < 12) {
    pagesUsed += 1;
    for (let b = 1; b <= m; b += 1) {
      let cand = null;
      for (let a = 0; a < b; a += 1) {
        const prev = best.get(`${pagesUsed - 1}:${a}`);
        if (!prev) continue;
        const h = heightFor(a, b);
        if (h > CAP) continue;
        const mx = Math.max(prev.h, h);
        const sq = prev.sq + h * h;
        if (!cand || mx < cand.h || (mx === cand.h && sq < cand.sq)) cand = { h: mx, sq, prev: a };
      }
      if (cand) best.set(`${pagesUsed}:${b}`, cand);
    }
  }
  if (!best.has(`${pagesUsed}:${m}`)) {
    return comps.map((comp) => [{ comp, rows: comp.matches.slice() }]);
  }

  const cuts = [];
  let idx = m;
  let k = pagesUsed;
  while (k > 1) {
    const a = best.get(`${k}:${idx}`).prev;
    cuts.push(positions[a]);
    idx = a;
    k -= 1;
  }
  cuts.reverse();

  const bounds = [0, ...cuts, m];
  const pages = [];
  for (let i = 0; i < bounds.length - 1; i += 1) {
    pages.push(segmentsFor(atoms, positions[bounds[i]], positions[bounds[i + 1]]));
  }
  return pages;
}

/* -------------------------------- الرسم -------------------------------- */

function countLabel(n) {
  if (n === 1) return 'مباراة واحدة';
  if (n === 2) return 'مباراتان';
  return `${n} مباريات`;
}

function drawCompHeader(ctx, seg, continued, y) {
  const { comp, rows } = seg;
  const name = comp.name + (continued ? '' : '');
  theme.text(ctx, name, theme.W - 40, y + 38, { size: 31, weight: 900, color: theme.C.green });
  const nameW = theme.measure(ctx, name, 31, 900);

  let cursor = theme.W - 40 - nameW - 12;
  if (continued) {
    const contW = theme.measure(ctx, 'تابع', 19, 800);
    theme.text(ctx, 'تابع', cursor, y + 36, { size: 19, weight: 800, color: '#7fbf95' });
    cursor -= contW + 9;
  }
  if (comp.round) {
    theme.text(ctx, comp.round, cursor, y + 36, { size: 20, weight: 700, color: '#9db3a6' });
    cursor -= theme.measure(ctx, comp.round, 20, 700) + 16;
  }

  const g = ctx.createLinearGradient(40, y, cursor, y);
  g.addColorStop(0, 'rgba(62,210,124,0)');
  g.addColorStop(1, 'rgba(62,210,124,0.40)');
  ctx.fillStyle = g;
  ctx.fillRect(40, y + 31, Math.max(0, cursor - 54), 1);

  theme.text(ctx, countLabel(rows.length), 40, y + 37, { size: 18, weight: 700, color: '#7d9a8a', align: 'left' });
}

function drawCrestChip(ctx, image, x, y) {
  if (!image) return;
  theme.roundRect(ctx, x, y, 40, 40, 10);
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(150,255,195,0.18)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.drawImage(image, x + 4, y + 4, 32, 32);
}

function drawChannel(ctx, match, y) {
  const ch = theme.channelLabel(match.channel);
  const extraW = ch.extra ? theme.measure(ctx, 'اكسترا', 16, 800) + 6 : 0;
  const pillW = Math.min(226, theme.measure(ctx, ch.text, 20, 800) + 20 + extraW);
  theme.roundRect(ctx, 40, y + 12, pillW, 28, 6);
  ctx.fillStyle = ch.none ? theme.C.noneBg : theme.C.pillBg;
  ctx.fill();
  ctx.strokeStyle = ch.none ? 'rgba(90,140,110,0.22)' : theme.C.pillBorder;
  ctx.lineWidth = 1;
  ctx.stroke();
  theme.text(ctx, ch.text, 40 + pillW - 10, y + 32, {
    size: 20,
    weight: 800,
    color: ch.none ? theme.C.noneText : theme.C.pillText,
    align: 'right',
    dir: ch.ltr ? 'ltr' : 'rtl',
  });
  if (ch.extra) {
    theme.text(ctx, 'اكسترا', 40 + pillW - 10 - theme.measure(ctx, ch.text, 20, 800) - 6, y + 32, {
      size: 16,
      weight: 800,
      color: '#9fe3bb',
      align: 'right',
    });
  }

  const commentator = String(match.commentator || '').trim();
  const known = commentator && commentator !== NOT_ANNOUNCED;
  theme.text(ctx, known ? commentator : NOT_ANNOUNCED, 40, y + 62, {
    size: 16,
    weight: known ? 700 : 600,
    color: known ? theme.C.cm : theme.C.cmNa,
    align: 'left',
  });
}

function drawRow(ctx, match, y, crestImages) {
  ctx.fillStyle = 'rgba(120,225,165,0.10)';
  ctx.fillRect(40, y, theme.W - 80, 1);

  const [tn, td] = theme.time12(match.time);
  const timeW = theme.measure(ctx, tn, 36, 900);
  theme.text(ctx, tn, theme.W - 40, y + 54, { size: 36, weight: 900, align: 'right', dir: 'ltr' });
  theme.text(ctx, td, theme.W - 40 - timeW - 7, y + 52, { size: 20, weight: 700, color: '#a7c4b3' });

  drawChannel(ctx, match, y);

  const home = String(match.home || '');
  const away = String(match.away || '');
  const small = home.length + away.length > 26;
  const nameSize = small ? 26 : 30;
  const homeW = theme.measure(ctx, home, nameSize, 800);
  const awayW = theme.measure(ctx, away, nameSize, 800);
  const chipW = 40;
  const gap = 8;
  const xW = 24;
  const sideGap = 12;
  const groupW = chipW + gap + awayW + sideGap + xW + sideGap + homeW + gap + chipW;
  const x = (theme.W - groupW) / 2;
  const midY = y + ROW_H / 2;

  drawCrestChip(ctx, crestImages.home, x + groupW - chipW, midY - 20);
  theme.text(ctx, home, x + groupW - chipW - gap, midY + 10, { size: nameSize, weight: 800, color: theme.C.teamText });
  theme.text(ctx, '×', x + groupW - chipW - gap - homeW - sideGap - xW / 2, midY + 8, {
    size: 24,
    weight: 700,
    color: '#5d8a72',
    align: 'center',
  });
  theme.text(ctx, away, x + chipW + gap + awayW, midY + 10, { size: nameSize, weight: 800, color: theme.C.teamText });
  drawCrestChip(ctx, crestImages.away, x, midY - 20);
}

async function renderPage(segs, page, total, dateLabel, assets) {
  const height = pageHeight(segs);
  const { canvas, ctx } = theme.createPage(height);

  theme.drawBackground(ctx, height);
  theme.drawArt(ctx, height, assets);
  theme.drawWatermarkText(ctx, height);
  theme.drawHeader(ctx, assets, page, total);
  theme.drawTitle(ctx, 'مباريات اليوم', dateLabel.main, dateLabel.sub);
  theme.drawRule(ctx, 296);

  let y = 306;
  let previousComp = null;
  for (const seg of segs) {
    const continued = previousComp !== null && previousComp === seg.comp.name;
    drawCompHeader(ctx, seg, continued, y);
    y += COMP_H;

    for (const match of seg.rows) {
      const [homeCrest, awayCrest] = await Promise.all([
        crests.crest(match.home, match.homeCrest),
        crests.crest(match.away, match.awayCrest),
      ]);
      drawRow(ctx, match, y, { home: homeCrest, away: awayCrest });
      y += ROW_H;
    }
    previousComp = seg.comp.name;
  }

  theme.drawFooter(ctx, height, assets);
  return canvas;
}

/**
 * الرسمة نفسها.
 * input: { matches: [...], dateLabel: {main, sub} }
 * بترجّع مصفوفة صور JPEG، واحدة لكل صفحة.
 */
async function render(input) {
  const data = input || {};
  const matches = Array.isArray(data.matches) ? data.matches : [];
  if (!matches.length) throw new Error('مفيش ماتشات ترسم');

  const comps = groupByCompetition(matches);
  const pages = paginate(comps);
  const assets = await theme.loadAssets();

  const dateLabel = data.dateLabel || { main: '', sub: 'بتوقيت القاهرة' };
  const buffers = [];
  for (let i = 0; i < pages.length; i += 1) {
    const canvas = await renderPage(pages[i], i + 1, pages.length, dateLabel, assets);
    buffers.push(canvas.toBuffer('image/jpeg', 92));
  }
  return buffers;
}

module.exports = { render, paginate, groupByCompetition, pageHeight, COMP_H, ROW_H, HDR_H, FOOT_H, CAP, MIN_H };
