'use strict';

const { getStore: netlifyGetStore } = require('@netlify/blobs');

const stores = new Map();
const memory = new Map();

function fallback(storeName) {
  const db = memory.get(storeName) || new Map();
  memory.set(storeName, db);
  return {
    async get(key, o = {}) { return db.has(key) ? (o.type === 'json' ? db.get(key) : JSON.stringify(db.get(key))) : null; },
    async setJSON(key, v) { db.set(key, v); return { modified: true }; },
    async delete(key) { db.delete(key); },
  };
}

function getStore(storeName) {
  if (stores.has(storeName)) return stores.get(storeName);
  let inner;
  try {
    inner = netlifyGetStore({ name: storeName, consistency: 'eventual' });
  } catch (err) {
    console.error('[blobs] no context, memory fallback:', err && err.message);
    inner = fallback(storeName);
  }
  const store = {
    async get(key, o) { try { return await inner.get(key, o); } catch (e) { console.error('[blobs] get:', e && e.message); return null; } },
    async setJSON(key, v) { try { return await inner.setJSON(key, v); } catch (e) { console.error('[blobs] set:', e && e.message); return { modified: false }; } },
    async delete(key) { try { return await inner.delete(key); } catch (e) { console.error('[blobs] del:', e && e.message); } },
  };
  stores.set(storeName, store);
  return store;
}

module.exports = { getStore, usingNetlifyBlobs: true };
