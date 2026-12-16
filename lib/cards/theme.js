'use strict';

/**
 * الأساس المشترك لكروت المباريات: الخطوط، الأصول، الخلفية، الهيدر، الفوتر.
 * نفس أرقام التصميم المعتمد (1080 عرض، هوية أحمر/أسود/أخضر).
 */

const fs = require('fs');
const path = require('path');
const { createCanvas, GlobalFonts, loadImage } = require('@napi-rs/canvas');

const ROOT = path.join(__dirname, '..', '..');
const ASSETS = path.join(ROOT, 'assets', 'cards');
const FONTS = path.join(ROOT, 'fonts');

const W = 1080;

const C = {
  bg: '#07080a',
  white: '#ffffff',
  green: '#37e884',
  greenSoft: '#3ae888',
  gold: '#ffd166',
  muted: '#9db2d8',
  teamText: '#f2f6ff',
  pillText: '#d9ffe7',
  pillBg: 'rgba(12,42,26,0.88)',
  pillBorder: 'rgba(62,205,124,0.38)',
  noneText: '#7d9a88',
  noneBg: 'rgba(16,26,20,0.72)',
  cm: '#c6e8d4',
  cmNa: '#7d9b89',
};

let fontsReady = false;
function ensureFonts() {
  if (fontsReady) return;
  for (const file of ['Tajawal-Regular.ttf', 'Tajawal-Bold.ttf']) {
    const full = path.join(FONTS, file);
    if (fs.existsSync(full)) GlobalFonts.registerFromPath(full, 'TW');
  }
  fontsReady = true;
}

function font(weight, size) {
  return `${weight} ${size}px TW`;
}

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function text(ctx, str, x, y, opts = {}) {
  const { size = 30, weight = 700, color = C.white, align = 'right', dir = 'rtl' } = opts;
  ctx.save();
  ctx.font = font(weight, size);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.direction = dir;
  ctx.fillText(String(str == null ? '' : str), x, y);
  ctx.restore();
}

function measure(ctx, str, size, weight) {
  ctx.save();
  ctx.font = font(weight || 700, size);
  ctx.direction = 'rtl';
  const value = ctx.measureText(String(str == null ? '' : str)).width;
  ctx.restore();
  return value;
}

/* -------------------------------- الأصول -------------------------------- */

let images = null;

async function loadAssets() {
  ensureFonts();
  if (images) return images;
  const safe = async (file) => {
    try {
      return await loadImage(fs.readFileSync(path.join(ASSETS, file)));
    } catch (err) {
      console.warn(`[SPIDER TV cards] مش قادر أحمّل ${file}:`, err && err.message);
      return null;
    }
  };
  // اللوجو موجود أصلًا في الموقع، فمش محتاجين نسخة تانية
  let logo = null;
  try {
    logo = await loadImage(fs.readFileSync(path.join(ROOT, 'public', 'logo-mark.png')));
  } catch (err) {
    console.warn('[SPIDER TV cards] مش قادر أحمّل اللوجو:', err && err.message);
  }
  images = {
    logo,
    noise: await safe('noise.png'),
    web: await safe('web.png'),
    spider: await safe('spider.png'),
    appstore: await safe('appstore.png'),
    gplay: await safe('gplay.png'),
  };
  return images;
}

/* ------------------------------- الخلفية ------------------------------- */

function radial(ctx, cx, cy, r, stops, height) {
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  for (const [pos, color] of stops) g.addColorStop(pos, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, height);
}

function drawBackground(ctx, H) {
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, W, H);

  // شعاع أحمر من أعلى الشمال
  ctx.save();
  ctx.translate(-190 + 260, 60 + (H * 0.62) / 2);
  ctx.rotate((16 * Math.PI) / 180);
  const g1 = ctx.createLinearGradient(0, -(H * 0.62) / 2, 0, (H * 0.62) / 2);
  g1.addColorStop(0, 'rgba(226,32,48,0.95)');
  g1.addColorStop(0.55, 'rgba(140,16,30,0.26)');
  g1.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.filter = 'blur(70px)';
  ctx.fillStyle = g1;
  ctx.fillRect(-260, -(H * 0.62) / 2, 520, H * 0.62);
  ctx.restore();

  // شعاع أخضر من اليمين
  ctx.save();
  ctx.translate(W + 230 - 280, 430 + (H * 0.55) / 2);
  ctx.rotate((-13 * Math.PI) / 180);
  const g2 = ctx.createLinearGradient(0, -(H * 0.55) / 2, 0, (H * 0.55) / 2);
  g2.addColorStop(0, 'rgba(26,170,84,0.88)');
  g2.addColorStop(0.6, 'rgba(226,32,48,0.16)');
  g2.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.filter = 'blur(70px)';
  ctx.fillStyle = g2;
  ctx.fillRect(-280, -(H * 0.55) / 2, 560, H * 0.55);
  ctx.restore();
  ctx.filter = 'none';

  radial(ctx, 90, H * 0.18 + 260, 260, [
    [0, 'rgba(255,58,74,0.46)'],
    [1, 'rgba(0,0,0,0)'],
  ], H);
  radial(ctx, W - 320, H * 0.6 + 170, 300, [
    [0, 'rgba(40,205,112,0.40)'],
    [1, 'rgba(0,0,0,0)'],
  ], H);

  // خطوط الإضاءة المايلة
  ctx.save();
  ctx.globalAlpha = 0.5;
  ctx.translate(-150 + 380, 60 + 4);
  ctx.rotate((26 * Math.PI) / 180);
  const beam = ctx.createLinearGradient(0, 0, 760, 0);
  beam.addColorStop(0, 'rgba(255,255,255,0)');
  beam.addColorStop(0.45, 'rgba(255,122,132,0.70)');
  beam.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = beam;
  ctx.filter = 'blur(2px)';
  ctx.fillRect(0, 0, 760, 9);
  ctx.restore();

  ctx.save();
  ctx.globalAlpha = 0.45;
  ctx.translate(-150 + 380, 60 + 23);
  ctx.rotate((26 * Math.PI) / 180);
  const beamG = ctx.createLinearGradient(0, 0, 760, 0);
  beamG.addColorStop(0, 'rgba(255,255,255,0)');
  beamG.addColorStop(0.45, 'rgba(62,232,132,0.62)');
  beamG.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = beamG;
  ctx.filter = 'blur(22px)';
  ctx.fillRect(0, 0, 760, 46);
  ctx.restore();
  ctx.filter = 'none';
}

function drawWatermarkText(ctx, H) {
  ctx.save();
  ctx.translate(W / 2, H * 0.42);
  ctx.rotate((-20 * Math.PI) / 180);
  ctx.font = font(900, 66);
  ctx.fillStyle = 'rgba(99,255,164,0.020)';
  ctx.direction = 'ltr';
  ctx.textAlign = 'left';
  for (let row = -3; row <= 3; row += 1) {
    for (let col = -2; col <= 2; col += 1) {
      ctx.fillText('SPIDER', col * 330, row * 260);
    }
  }
  ctx.restore();
}

function drawArt(ctx, H, assets) {
  if (assets.logo) {
    ctx.save();
    ctx.globalAlpha = 0.10;
    ctx.drawImage(assets.logo, W / 2 - 360, H * 0.31, 720, 720);
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = 0.085;
    ctx.translate(80, H - 280);
    ctx.rotate((-12 * Math.PI) / 180);
    ctx.drawImage(assets.logo, -170, -170, 340, 340);
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = 0.07;
    ctx.translate(W - 55, 245);
    ctx.rotate((9 * Math.PI) / 180);
    ctx.drawImage(assets.logo, -95, -95, 190, 190);
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = 0.075;
    ctx.translate(W - 60, H - 570);
    ctx.rotate((14 * Math.PI) / 180);
    ctx.drawImage(assets.logo, -140, -140, 280, 280);
    ctx.restore();
  }

  if (assets.web) {
    ctx.save();
    ctx.globalAlpha = 0.26;
    ctx.drawImage(assets.web, W / 2 - 340, -6, 680, 340);
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = 0.13;
    ctx.translate(-8, -8);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(assets.web, 0, 0, 680, 340);
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = 0.13;
    ctx.translate(W + 8, H + 8);
    ctx.rotate(-Math.PI / 2);
    ctx.drawImage(assets.web, 0, 0, 680, 340);
    ctx.restore();
  }

  if (assets.spider) {
    ctx.save();
    ctx.drawImage(assets.spider, W / 2 - 32, 0, 64, 132);
    ctx.restore();
  }

  const vig = ctx.createRadialGradient(W / 2, H * 0.44, 0, W / 2, H * 0.44, W * 0.62);
  vig.addColorStop(0.3, 'rgba(0,0,0,0)');
  vig.addColorStop(0.72, 'rgba(0,0,0,0.55)');
  vig.addColorStop(1, 'rgba(0,0,0,0.9)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, W, H);

  if (assets.noise) {
    ctx.save();
    ctx.globalAlpha = 0.055;
    ctx.globalCompositeOperation = 'overlay';
    for (let y = 0; y < H; y += 260) {
      for (let x = 0; x < W; x += 260) ctx.drawImage(assets.noise, x, y, 260, 260);
    }
    ctx.restore();
  }
}

/* -------------------------------- الهيدر -------------------------------- */

function drawHeader(ctx, assets, page, total) {
  if (assets.logo) ctx.drawImage(assets.logo, 44, 34, 84, 84);
  const baseX = 44 + 84 + 14;
  text(ctx, 'SPIDER', baseX, 34 + 44, { size: 44, weight: 900, align: 'left', dir: 'ltr' });
  const spiderW = measure(ctx, 'SPIDER', 44, 900) + 10;
  text(ctx, 'TV', baseX + spiderW, 34 + 44, { size: 44, weight: 900, color: C.greenSoft, align: 'left', dir: 'ltr' });
  text(ctx, 'أسرع تحديثات في مصر', baseX, 34 + 70, { size: 16, weight: 700, color: C.greenSoft, align: 'left' });

  text(ctx, 'Multiple qualities', W - 44, 57, { size: 17, weight: 700, color: '#b9d6c5', align: 'right', dir: 'ltr' });
  const chips = ['LO', 'SD', 'HD', 'FHD', '4K'];
  const chipsX = W - 44 - chips.length * 44 - (chips.length - 1) * 6;
  chips.forEach((label, i) => {
    const on = i === chips.length - 1;
    const x = chipsX + i * 50;
    roundRect(ctx, x, 75, 44, 30, 5);
    ctx.fillStyle = on ? C.green : 'rgba(10,38,24,0.66)';
    ctx.fill();
    ctx.strokeStyle = on ? C.green : 'rgba(62,205,124,0.45)';
    ctx.lineWidth = 1;
    ctx.stroke();
    text(ctx, label, x + 22, 96, {
      size: 14,
      weight: 700,
      color: on ? '#04140a' : '#d9ffe7',
      align: 'center',
      dir: 'ltr',
    });
  });

  if (total > 1) {
    const label = `صفحة ${page} من ${total}`;
    const pw = measure(ctx, label, 19, 800) + 32;
    roundRect(ctx, W - 44 - pw, 112, pw, 32, 20);
    ctx.fillStyle = 'rgba(10,32,20,0.86)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(62,210,124,0.48)';
    ctx.lineWidth = 1;
    ctx.stroke();
    text(ctx, label, W - 44 - pw / 2, 134, { size: 19, weight: 800, color: '#dbffe8', align: 'center' });
  }
}

function drawTitle(ctx, title, dateMain, dateSub) {
  ctx.save();
  ctx.shadowColor = 'rgba(226,32,48,0.80)';
  ctx.shadowBlur = 26;
  text(ctx, title, W / 2, 140 + 76, { size: 76, weight: 900, align: 'center' });
  ctx.shadowColor = 'rgba(26,170,84,0.38)';
  ctx.shadowBlur = 74;
  text(ctx, title, W / 2, 140 + 76, { size: 76, weight: 900, align: 'center' });
  ctx.restore();

  const mainW = measure(ctx, dateMain, 34, 800);
  const subW = measure(ctx, dateSub, 26, 700);
  const dotW = measure(ctx, '·', 26, 700);
  const totalW = mainW + 10 + dotW + 10 + subW;
  const rightEdge = W / 2 + totalW / 2;
  text(ctx, dateMain, rightEdge, 262, { size: 34, weight: 800, color: '#eafff1', align: 'right' });
  text(ctx, '·', rightEdge - mainW - 10, 262, { size: 26, weight: 700, color: '#8fae9d', align: 'right' });
  text(ctx, dateSub, rightEdge - mainW - 10 - dotW - 10, 262, { size: 26, weight: 700, color: '#8fae9d', align: 'right' });
}

function drawRule(ctx, y) {
  const g = ctx.createLinearGradient(60, y, W - 60, y);
  g.addColorStop(0, 'rgba(226,32,48,0)');
  g.addColorStop(0.5, 'rgba(62,230,132,0.72)');
  g.addColorStop(1, 'rgba(226,32,48,0)');
  ctx.fillStyle = g;
  ctx.fillRect(60, y, W - 120, 2);
}

function drawFooter(ctx, H, assets) {
  const footTop = H - 184;
  drawRule(ctx, footTop - 10);

  if (assets.appstore) ctx.drawImage(assets.appstore, 40, footTop + 4, 106, 40);
  if (assets.gplay) ctx.drawImage(assets.gplay, 156, footTop + 4, 126, 40);

  const teamLabel = 'SPIDER TV TEAM';
  const teamW = measure(ctx, teamLabel, 21, 900);
  const logoSize = 40;
  const totalW = teamW + 10 + logoSize;
  const teamX = (W - totalW) / 2;
  text(ctx, teamLabel, teamX, footTop + 32, { size: 21, weight: 900, color: '#c8e6d4', align: 'left', dir: 'ltr' });
  if (assets.logo) ctx.drawImage(assets.logo, teamX + teamW + 10, footTop + 10, logoSize, logoSize);

  text(ctx, 'شاهد علي أي جهاز', W - 40, footTop + 34, { size: 22, weight: 700, color: '#c8e6d4' });
  text(ctx, 'التقطيع ده حاجة مش بنسمع عنها', W / 2, footTop + 72, {
    size: 17,
    weight: 700,
    color: '#9db3a6',
    align: 'center',
  });
}

/* -------------------------------- مساعدات -------------------------------- */

/** 24 ساعة => [«4:45», «ظهرًا/مساءً/صباحًا»]. */
function time12(value) {
  const m = String(value || '').match(/(\d{1,2}):(\d{2})/);
  if (!m) return ['', ''];
  const hour = Number(m[1]);
  const suffix = hour < 12 ? 'صباحًا' : hour < 17 ? 'ظهرًا' : 'مساءً';
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return [`${hour12}:${m[2]}`, suffix];
}

/** اسم القناة زي ما بيتكتب على الكارت. */
function channelLabel(raw) {
  const value = String(raw || '').trim();
  if (!value) return { text: 'غير معلن', none: true };
  const norm = value.replace(/[أإآ]/g, 'ا').toLowerCase();
  const num = (norm.match(/(\d+)/) || [])[1];
  if (/bein|بي ?ان|بى ?ان/.test(norm)) {
    if (/extra|اكسترا|إكسترا/.test(norm)) return { text: `HD${num || ''}`, extra: true };
    return { text: `HD${num || ''}` };
  }
  if (/ثمانيه|ثمانية/.test(norm)) return { text: `8.${num || 1}` };
  if (/الكاس/.test(norm)) return { text: `كأس ${num || 1}`, kass: true };
  return { text: value, ltr: /^[A-Za-z0-9 .]+$/.test(value) };
}

function createPage(height) {
  const canvas = createCanvas(W, height);
  return { canvas, ctx: canvas.getContext('2d') };
}

module.exports = {
  W,
  C,
  ASSETS,
  ensureFonts,
  loadAssets,
  font,
  roundRect,
  text,
  measure,
  drawBackground,
  drawWatermarkText,
  drawArt,
  drawHeader,
  drawTitle,
  drawRule,
  drawFooter,
  time12,
  channelLabel,
  createPage,
};
