'use strict';

/**
 * تخزين بسيط في ملف JSON واحد.
 * - البيانات بتتحفظ على الديسك بعد كل تغيير، فبتفضل موجودة بعد إعادة التشغيل.
 * - الكتابة بتحصل على ملف مؤقت وبعدين rename، عشان الملف مايتلفش لو السيرفر وقع في نص الكتابة.
 * - لإعادة التصفير: امسح ملف البيانات (أو شغّل npm run reset).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { hashPassword } = require('./auth');

const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(__dirname, '..', 'data', 'data.json');

let data = null;

function emptyData() {
  return { version: 1, subscribers: [], updates: [] };
}

function load() {
  if (data) return data;
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    data = {
      version: 1,
      subscribers: Array.isArray(parsed.subscribers) ? parsed.subscribers : [],
      updates: Array.isArray(parsed.updates) ? parsed.updates : [],
    };
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('[SPIDER TV] تعذر قراءة ملف البيانات، هنبدأ بملف فاضي:', err.message);
    }
    data = emptyData();
  }
  return data;
}

function save() {
  const dir = path.dirname(DATA_FILE);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${DATA_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, DATA_FILE);
}

function nowIso() {
  return new Date().toISOString();
}

/* ------------------------------- التحديثات ------------------------------- */

function listUpdates() {
  return load()
    .updates.slice()
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function createUpdate({ title, body }) {
  const db = load();
  const update = {
    id: crypto.randomUUID(),
    title: String(title || '').trim(),
    body: String(body || '').trim(),
    createdAt: nowIso(),
  };
  db.updates.push(update);
  save();
  return update;
}

function deleteUpdate(id) {
  const db = load();
  const before = db.updates.length;
  db.updates = db.updates.filter((u) => u.id !== id);
  if (db.updates.length === before) return false;
  save();
  return true;
}

/* ------------------------------- المشتركون ------------------------------- */

function publicSubscriber(sub) {
  return {
    id: sub.id,
    username: sub.username,
    m3uUrl: sub.m3uUrl,
    createdAt: sub.createdAt,
  };
}

function listSubscribers() {
  return load()
    .subscribers.slice()
    .sort((a, b) => String(a.username).localeCompare(String(b.username), 'en'))
    .map(publicSubscriber);
}

function getSubscriberById(id) {
  const sub = load().subscribers.find((s) => s.id === id);
  return sub ? publicSubscriber(sub) : null;
}

function getSubscriberByUsername(username) {
  const wanted = String(username || '').trim().toLowerCase();
  return load().subscribers.find((s) => s.usernameLower === wanted) || null;
}

function usernameExists(username) {
  return Boolean(getSubscriberByUsername(username));
}

function createSubscriber({ username, password, m3uUrl }) {
  const db = load();
  const clean = String(username || '').trim();
  const sub = {
    id: crypto.randomUUID(),
    username: clean,
    usernameLower: clean.toLowerCase(),
    passwordHash: hashPassword(password),
    m3uUrl: String(m3uUrl || '').trim(),
    createdAt: nowIso(),
  };
  db.subscribers.push(sub);
  save();
  return publicSubscriber(sub);
}

function deleteSubscriber(id) {
  const db = load();
  const before = db.subscribers.length;
  db.subscribers = db.subscribers.filter((s) => s.id !== id);
  if (db.subscribers.length === before) return false;
  save();
  return true;
}

module.exports = {
  DATA_FILE,
  listUpdates,
  createUpdate,
  deleteUpdate,
  listSubscribers,
  getSubscriberById,
  getSubscriberByUsername,
  usernameExists,
  createSubscriber,
  deleteSubscriber,
};
