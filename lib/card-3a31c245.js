'use strict';

/**
 * كارت الإعلان اللي بيتولد مع كل بوست جديد.
 *
 * الشكل: خلفية كحلي غامق، اسم القناة مكرر كعلامة مائية باهتة، لوجو سبايدر فوق في
 * النص وتحته الشعار، البوستر على الشمال وتحته شريط باسم العمل، وعلى اليمين شارة
 * «يعرض الآن» وسنة الإنتاج والقصة، وفي الآخر شريط سفلي فيه اسم القناة والموقع،
 * وكله جوه إطار رفيع.
 *
 * قواعد:
 *  - أي مشكلة (خط ناقص، بوستر مش راضي ينزل، أي خطأ في الرسم) بترمي استثناء،
 *    واللي بينادي بيرجع للطريقة القديمة (البوستر لوحده). الكارت عمره ما بيوقف بوست.
 *  - مفيش أي بيانات بتتكتب بالإيد: البوستر والاسم والسنة والقصة كلهم من العمل.
 */

const fs = require('fs');
const path = require('path');
const { createCanvas, GlobalFonts, loadImage } = require('@napi-rs/canvas');

const W = 1080;
const H = 1350;
const FONT = 'Tajawal';
const FOOTER_SLOGAN = 'من غير تقطيع ولا انتظار، سبايدر TV معاك في كل دار';

const COLORS = {
  bgTop: '#0a1230',
  bgBottom: '#152257',
  gold: '#f5b83d',
  goldDeep: '#d99413',
  ink: '#08102a',
  text: '#f2f5ff',
  muted: '#aab6d6',
  frame: 'rgba(245, 184, 61, 0.55)',
};

const POSTER_TIMEOUT_MS = Math.max(2000, Number(process.env.CARD_POSTER_TIMEOUT_MS) || 8000);
const POSTER_MAX_BYTES = 8 * 1024 * 1024;

let fontsReady = false;

/** تحميل خطوط العربية مرة واحدة. */
function ensureFonts() {
  if (fontsReady) return true;
  const dir = path.join(__dirname, '..', 'fonts');
  let loaded = 0;
  for (const file of ['Tajawal-Regular.ttf', 'Tajawal-Bold.ttf']) {
    const full = path.join(dir, file);
    try {
      if (!fs.existsSync(full)) continue;
      GlobalFonts.registerFromPath(full, FONT);
      loaded += 1;
    } catch (err) {
      console.warn(`[SPIDER TV card] مش قادر أحمّل الخط ${file}:`, err && err.message);
    }
  }
  fontsReady = loaded > 0;
  if (!fontsReady) console.warn('[SPIDER TV card] مجلد fonts مفيهوش خط عربي — الكارت هيتخطى.');
  return fontsReady;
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

function setFont(ctx, weight, size) {
  ctx.font = `${weight} ${size}px ${FONT}`;
}

/** تقسيم النص لسطور مع قص عند آخر سطر مسموح و«…». */
function clip(ctx, text, maxWidth, maxLines) {
  const words = String(text == null ? '' : text).replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  let current = '';
  let used = 0;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth) {
      current = next;
      used = i + 1;
      continue;
    }
    if (current) {
      lines.push(current);
      if (lines.length === maxLines) break;
    }
    current = word;
    used = i + 1;
  }
  if (current && lines.length < maxLines) lines.push(current);

  const truncated = used < words.length;
  if (lines.length && truncated) {
    let last = lines[lines.length - 1];
    while (last && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    lines[lines.length - 1] = `${last}…`;
  }
  return lines;
}

async function fetchPoster(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), POSTER_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; SPIDER-TV/2.0)', accept: 'image/*' },
    });
    if (!response.ok) throw new Error(`البوستر رجّع ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length) throw new Error('البوستر نزل فاضي');
    if (buffer.length > POSTER_MAX_BYTES) throw new Error('البوستر أكبر من الحد');
    return buffer;
  } finally {
    clearTimeout(timer);
  }
}

function drawBackground(ctx) {
  const gradient = ctx.createLinearGradient(0, 0, W, H);
  gradient.addColorStop(0, COLORS.bgTop);
  gradient.addColorStop(1, COLORS.bgBottom);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, W, H);

  const glow = ctx.createRadialGradient(W / 2, 150, 20, W / 2, 150, 520);
  glow.addColorStop(0, 'rgba(245, 184, 61, 0.16)');
  glow.addColorStop(1, 'rgba(245, 184, 61, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, 640);

  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.rotate((-24 * Math.PI) / 180);
  ctx.globalAlpha = 0.04;
  ctx.fillStyle = '#ffffff';
  setFont(ctx, 700, 96);
  ctx.textAlign = 'center';
  ctx.direction = 'ltr';
  for (let row = -5; row <= 5; row += 1) {
    const offset = row % 2 === 0 ? 0 : 280;
    for (let col = -3; col <= 3; col += 1) {
      ctx.fillText('SPIDER TV', col * 560 + offset, row * 150);
    }
  }
  ctx.restore();
}

function drawFrame(ctx) {
  ctx.save();
  ctx.strokeStyle = COLORS.frame;
  ctx.lineWidth = 3;
  roundRect(ctx, 26, 26, W - 52, H - 52, 30);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(245, 184, 61, 0.16)';
  ctx.lineWidth = 1.5;
  roundRect(ctx, 40, 40, W - 80, H - 80, 24);
  ctx.stroke();
  ctx.restore();
}

// علم مصر مرسوم بالكود (مفيش خط إيموجي على السيرفر)
function drawFlag(ctx, x, y, w, h) {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 3);
  ctx.clip();
  ctx.fillStyle = '#CE1126';
  ctx.fillRect(x, y, w, h / 3);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(x, y + h / 3, w, h / 3);
  ctx.fillStyle = '#111111';
  ctx.fillRect(x, y + (2 * h) / 3, w, h / 3);
  ctx.restore();
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 3);
  ctx.stroke();
  ctx.restore();
}

function drawHeader(ctx, logo, slogan) {
  const baseline = 244;
  ctx.save();
  if (logo) {
    const size = 128;
    ctx.drawImage(logo, (W - size) / 2, 62, size, size);
  }
  ctx.direction = 'rtl';
  ctx.fillStyle = COLORS.gold;
  setFont(ctx, 700, 38);

  // الشعار + العلم كمجموعة واحدة في نص العرض
  const flagW = 39;
  const flagH = 26;
  const gap = 14;
  const textW = Math.min(ctx.measureText(slogan).width, W - 200);
  const startX = (W - (textW + gap + flagW)) / 2;

  ctx.textAlign = 'left';
  ctx.fillText(slogan, startX, baseline);
  ctx.restore();

  drawFlag(ctx, startX + textW + gap, baseline - flagH, flagW, flagH);

  const lineY = 276;
  const grad = ctx.createLinearGradient(120, lineY, W - 120, lineY);
  grad.addColorStop(0, 'rgba(245, 184, 61, 0)');
  grad.addColorStop(0.5, 'rgba(245, 184, 61, 0.75)');
  grad.addColorStop(1, 'rgba(245, 184, 61, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(120, lineY, W - 240, 2);
}

function drawPoster(ctx, poster, title) {
  const x = 70;
  const y = 322;
  const w = 400;
  const h = 600;

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 30;
  ctx.shadowOffsetY = 12;
  ctx.fillStyle = '#0d1738';
  roundRect(ctx, x, y, w, h, 20);
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRect(ctx, x, y, w, h, 20);
  ctx.clip();
  const scale = Math.max(w / poster.width, h / poster.height);
  const drawW = poster.width * scale;
  const drawH = poster.height * scale;
  ctx.drawImage(poster, x + (w - drawW) / 2, y + (h - drawH) / 2, drawW, drawH);
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = 'rgba(245, 184, 61, 0.5)';
  ctx.lineWidth = 2;
  roundRect(ctx, x, y, w, h, 20);
  ctx.stroke();
  ctx.restore();

  const bannerY = y + h + 22;
  const bannerH = 96;
  const gradient = ctx.createLinearGradient(x, bannerY, x + w, bannerY + bannerH);
  gradient.addColorStop(0, COLORS.gold);
  gradient.addColorStop(1, COLORS.goldDeep);
  ctx.save();
  roundRect(ctx, x, bannerY, w, bannerH, 16);
  ctx.fillStyle = gradient;
  ctx.fill();
  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.fillStyle = COLORS.ink;
  setFont(ctx, 700, 40);
  const lines = clip(ctx, title, w - 48, 2);
  const lineHeight = 46;
  const startY = bannerY + bannerH / 2 - ((lines.length - 1) * lineHeight) / 2;
  lines.forEach((line, index) => {
    ctx.fillText(line, x + w / 2, startY + index * lineHeight + 14);
  });
  ctx.restore();
}

function drawBadge(ctx, x, y, text) {
  ctx.save();
  setFont(ctx, 700, 28);
  const width = ctx.measureText(text).width + 56;
  const height = 56;
  roundRect(ctx, x - width, y, width, height, height / 2);
  ctx.fillStyle = COLORS.gold;
  ctx.fill();
  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.fillStyle = COLORS.ink;
  ctx.fillText(text, x - width / 2, y + 38);
  ctx.restore();
  return height;
}

function drawDetails(ctx, details) {
  const right = W - 70;
  const left = 510;
  const width = right - left;

  // سطور المعلومات: بتتضاف بس لو البيانات موجودة
  const rows = [];
  if (details.year) rows.push(`سنة الإنتاج: ${details.year}`);
  if (details.genre) rows.push(`النوع: ${details.genre}`);
  if (details.category) rows.push(`التصنيف: ${details.category}`);
  if (details.episode) {
    const season = details.season ? `  ·  الموسم: ${details.season}` : '';
    rows.push(`الحلقة: ${details.episode}${season}`);
  } else if (details.season) {
    rows.push(`الموسم: ${details.season}`);
  }
  if (details.rating) rows.push(`التقييم: ${details.rating} من 10`);

  // نقيس القصة الأول عشان نعرف ارتفاع العمود ونوسّطه مع البوستر
  ctx.save();
  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  setFont(ctx, 400, 29);
  const storyLines = clip(ctx, details.story, width, 9);
  ctx.restore();

  const badgeH = 56;
  const rowH = 58;
  const labelH = 46;
  const lineH = 44;
  const totalH = badgeH + 48 + rows.length * rowH + labelH + storyLines.length * lineH;

  const posterTop = 322;
  const posterBlockH = 600 + 22 + 96;
  let y = posterTop + Math.max(0, (posterBlockH - totalH) / 2);

  y += drawBadge(ctx, right, y, 'يعرض الآن') + 48;

  ctx.save();
  ctx.direction = 'rtl';
  ctx.textAlign = 'right';

  rows.forEach((row) => {
    ctx.fillStyle = COLORS.text;
    // لو السطر طويل (زي اسم تصنيف طويل) بنصغّر الخط شوية بدل ما يتقطع
    let size = 34;
    setFont(ctx, 700, size);
    while (size > 26 && ctx.measureText(row).width > width) {
      size -= 2;
      setFont(ctx, 700, size);
    }
    ctx.fillText(row, right, y);
    y += rowH;
  });

  ctx.fillStyle = COLORS.gold;
  setFont(ctx, 700, 34);
  ctx.fillText('القصة', right, y);
  y += labelH;

  ctx.fillStyle = COLORS.muted;
  setFont(ctx, 400, 29);
  storyLines.forEach((line) => {
    ctx.fillText(line, right, y);
    y += lineH;
  });
  ctx.restore();
}

function drawFooter(ctx, footer) {
  const y = 1178;
  const x = 70;
  const w = W - 140;
  const h = 92;

  ctx.save();
  roundRect(ctx, x, y, w, h, 18);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(245, 184, 61, 0.28)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // اسم القناة إنجليزي (@handle)، فلازم يترسم LTR عشان علامة @ تيجي في أولها
  ctx.direction = 'ltr';
  ctx.textAlign = 'right';
  ctx.fillStyle = COLORS.gold;
  setFont(ctx, 700, 32);
  const channelX = x + w - 28;
  const channelWidth = ctx.measureText(footer.channel).width;
  ctx.fillText(footer.channel, channelX, y + 58);

  const sloganX = x + 28;
  const sloganWidth = Math.max(1, channelX - channelWidth - 32 - sloganX);
  ctx.direction = 'rtl';
  ctx.textAlign = 'left';
  ctx.fillStyle = COLORS.muted;
  setFont(ctx, 400, 28);
  ctx.fillText(FOOTER_SLOGAN, sloganX, y + 56, sloganWidth);
  ctx.restore();
}

/**
 * بيرسم الكارت ويرجّع Buffer PNG.
 * أي فشل بيرمي استثناء، واللي بينادي بيرجع للطريقة القديمة.
 */
async function render(options) {
  const opts = options || {};
  if (!ensureFonts()) throw new Error('مفيش خط عربي محمّل');

  const posterUrl = String(opts.posterUrl || '').trim();
  if (!/^https?:\/\//i.test(posterUrl)) throw new Error('مفيش رابط بوستر');

  const title = String(opts.title || '').replace(/\s+/g, ' ').trim();
  if (!title) throw new Error('مفيش اسم للعمل');

  const poster = await loadImage(await fetchPoster(posterUrl));

  let logo = null;
  try {
    const logoPath = path.join(__dirname, '..', 'public', 'logo-mark.png');
    if (fs.existsSync(logoPath)) logo = await loadImage(logoPath);
  } catch (err) {
    logo = null;
  }

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  drawBackground(ctx);
  drawHeader(ctx, logo, String(opts.slogan || 'أسرع تحديثات في مصر'));
  drawPoster(ctx, poster, title);
  drawDetails(ctx, {
    year: String(opts.year || '').trim(),
    genre: String(opts.genre || '').replace(/\s+/g, ' ').trim(),
    category: String(opts.category || '').replace(/\s+/g, ' ').trim(),
    episode: String(opts.episode || '').trim(),
    season: String(opts.season || '').trim(),
    rating: String(opts.rating || '').trim(),
    story: String(opts.story || '').replace(/\s+/g, ' ').trim(),
  });
  drawFooter(ctx, {
    channel: String(opts.channel || '').trim(),
  });
  drawFrame(ctx);

  // JPEG بجودة عالية: نفس الشكل تقريبًا وحجم أصغر بكتير في الرفع
  return canvas.toBuffer('image/jpeg', 92);
}

module.exports = { render, ensureFonts, W, H };
