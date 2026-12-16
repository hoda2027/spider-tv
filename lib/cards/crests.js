'use strict';

/**
 * شعارات الأندية: بتتنزّل مرة واحدة من نفس لينك الصورة اللي في يلا كورة،
 * وبتتحفظ على القرص الدائم، فمش بتنزل تاني.
 *
 * لو اللينك مش موجود أو التنزيل فشل: النادي بيتكتب باسمه من غير شعار
 * (زي التصميم: من غير مربع فاضي).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadImage } = require('@napi-rs/canvas');
const { DATA_DIR } = require('../blobs');

const CACHE_DIR = path.join(DATA_DIR, 'cards-crests');
const TIMEOUT_MS = Math.max(2000, Number(process.env.CREST_TIMEOUT_MS) || 8000);
const MAX_BYTES = 3 * 1024 * 1024;

const memory = new Map();

function keyFor(url) {
  return crypto.createHash('sha1').update(String(url)).digest('hex').slice(0, 20);
}

async function download(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        accept: 'image/*',
      },
    });
    if (!response.ok) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length || buffer.length > MAX_BYTES) return null;
    return buffer;
  } catch (err) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** بيرجّع صورة الشعار أو null. */
async function crest(name, url) {
  const link = String(url || '').trim();
  if (!/^https?:\/\//i.test(link)) return null;
  const key = keyFor(link);
  if (memory.has(key)) return memory.get(key);

  const file = path.join(CACHE_DIR, `${key}.png`);
  try {
    if (fs.existsSync(file)) {
      const image = await loadImage(fs.readFileSync(file));
      memory.set(key, image);
      return image;
    }
  } catch (err) {
    // الملف اتلف: بننزّله من جديد
  }

  const buffer = await download(link);
  if (!buffer) {
    memory.set(key, null);
    return null;
  }
  try {
    const image = await loadImage(buffer);
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(file, buffer);
    } catch (err) {
      console.warn('[SPIDER TV cards] مش قادر أحفظ الشعار:', err && err.message);
    }
    memory.set(key, image);
    return image;
  } catch (err) {
    memory.set(key, null);
    return null;
  }
}

module.exports = { crest, CACHE_DIR };
