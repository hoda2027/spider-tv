'use strict';

/**
 * طبقة صغيرة فوق التخزين، عشان باقي الكود مايفرقش معاه هو شغال فين:
 *  - على Netlify: بيستخدم Netlify Blobs (تخزين دائم، مجاني في الخطة المجانية).
 *  - على جهازك (node server.js): بيستخدم ملف JSON محلي في مجلد data/ عشان تقدر تجرب.
 * المتغير NETLIFY_BLOBS_CONTEXT بيبقى موجود أوتوماتيك جوه Netlify Functions.
 */

const fs = require('fs');
const path = require('path');

const USE_NETLIFY_BLOBS = Boolean(process.env.NETLIFY_BLOBS_CONTEXT);
const stores = new Map();

function localFile(storeName) {
  const dir = process.env.LOCAL_DATA_DIR
    ? path.resolve(process.env.LOCAL_DATA_DIR)
    : path.join(__dirname, '..', 'data');
  return path.join(dir, `${storeName}.json`);
}

function readLocal(storeName) {
  try {
    const raw = fs.readFileSync(localFile(storeName), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    return {};
  }
}

function writeLocal(storeName, db) {
  const file = localFile(storeName);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** نسخة محلية بنفس شكل Netlify Blobs المستخدم في الكود (get / setJSON / delete). */
function localStore(storeName) {
  return {
    async get(key, options = {}) {
      const db = readLocal(storeName);
      if (!Object.prototype.hasOwnProperty.call(db, key)) return null;
      const value = db[key];
      if (options && options.type === 'json') return value;
      return typeof value === 'string' ? value : JSON.stringify(value);
    },
    async setJSON(key, value) {
      const db = readLocal(storeName);
      db[key] = value;
      writeLocal(storeName, db);
      return { modified: true };
    },
    async delete(key) {
      const db = readLocal(storeName);
      delete db[key];
      writeLocal(storeName, db);
    },
  };
}

function getStore(storeName) {
  if (stores.has(storeName)) return stores.get(storeName);

  let store;
  if (USE_NETLIFY_BLOBS) {
    const { getStore: netlifyGetStore } = require('@netlify/blobs');
    // strong: عشان التحديث يبان فورًا بعد النشر مش بعد دقيقة.
    store = netlifyGetStore({ name: storeName, consistency: 'strong' });
  } else {
    store = localStore(storeName);
  }

  stores.set(storeName, store);
  return store;
}

module.exports = { getStore, usingNetlifyBlobs: USE_NETLIFY_BLOBS };
