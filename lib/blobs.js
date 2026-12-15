'use strict';

/**
 * التخزين: ملف JSON واحد لكل مخزن، على القرص الدائم.
 *
 * الكود كله بيتعامل مع نفس الواجهة اللي كانت مستخدمة قبل كده
 * (get / setJSON / delete)، فباقي الملفات مش محتاجة أي تعديل.
 *
 *  - الكتابة ذرّية: بنكتب في ملف مؤقت، بنعمله fsync، وبعدين rename.
 *    فلو السيرفر وقع في نص الكتابة، الملف القديم بيفضل سليم ومش بيتقطع.
 *  - نسخة واحدة في الذاكرة: العملية واحدة بس، فمفيش أكتر من كاتب على نفس الملف.
 *  - كل الملفات في DATA_DIR (افتراضي /data، اللي بيتوصل بالـ Volume على Railway).
 */

const fs = require('fs');
const path = require('path');

function pickDataDir() {
  const wanted = String(process.env.DATA_DIR || '').trim() || '/data';
  try {
    fs.mkdirSync(wanted, { recursive: true });
    fs.accessSync(wanted, fs.constants.W_OK);
    return wanted;
  } catch (err) {
    const fallback = path.join(process.cwd(), 'data');
    fs.mkdirSync(fallback, { recursive: true });
    console.warn(`[SPIDER TV storage] مش قادر أكتب في ${wanted} (${err && err.message}) — هستخدم ${fallback} مؤقتًا.`);
    console.warn('[SPIDER TV storage] لو ده على Railway، اتأكد إن الـ Volume متوصل على /data.');
    return fallback;
  }
}

const DATA_DIR = pickDataDir();
const entries = new Map();

function clone(value) {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(value));
}

function dataFileFor(name) {
  return path.join(DATA_DIR, `${name}.json`);
}

function readFromDisk(name) {
  const file = dataFileFor(name);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      console.error(`[SPIDER TV storage] مقدرتش أقرا ${file}: ${err.message}`);
    }
    return {};
  }
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    // الملف اتقرص لأي سبب: بنحتفظ بنسخة منه بدل ما نمسحه، وبنبدأ فاضي.
    const broken = `${file}.broken-${Date.now()}`;
    try {
      fs.copyFileSync(file, broken);
    } catch (copyErr) {
      /* مش مشكلة، بنكمل */
    }
    console.error(`[SPIDER TV storage] ${file} مش JSON سليم — اتحفظ في ${broken} وبدأنا فاضي.`);
    return {};
  }
}

/** كتابة ذرّية: ملف مؤقت + fsync + rename. */
function writeToDisk(file, data) {
  const text = `${JSON.stringify(data, null, 2)}\n`;
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, text, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

function entryFor(name) {
  const existing = entries.get(name);
  if (existing) return existing;
  const entry = { name, file: dataFileFor(name), data: readFromDisk(name), chain: Promise.resolve() };
  entries.set(name, entry);
  return entry;
}

function getStore(storeName) {
  const name = String(storeName || 'default');
  const entry = entryFor(name);

  return {
    name,
    async get(key, options = {}) {
      if (!Object.prototype.hasOwnProperty.call(entry.data, key)) return null;
      const value = entry.data[key];
      if (options && options.type === 'json') return clone(value);
      return typeof value === 'string' ? value : JSON.stringify(value);
    },
    async setJSON(key, value) {
      entry.data[key] = clone(value);
      const write = entry.chain.then(() => writeToDisk(entry.file, entry.data));
      entry.chain = write.catch(() => {});
      await write;
      return { modified: true };
    },
    async delete(key) {
      delete entry.data[key];
      const write = entry.chain.then(() => writeToDisk(entry.file, entry.data));
      entry.chain = write.catch(() => {});
      await write;
    },
  };
}

module.exports = { getStore, DATA_DIR, dataFileFor };
