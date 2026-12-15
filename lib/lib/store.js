'use strict';

/**
 * تخزين بيانات الموقع في Netlify Blobs.
 * كل البيانات بتتحفظ في مفتاح واحد اسمه "data" جوه store اسمه "spider-tv".
 * الشكل نفسه اللي كان في ملف JSON قبل كده: { version, subscribers, updates }.
 * مفيش كاش في الذاكرة، عشان أي تغيير من لوحة التحكم يبان على طول.
 */

const crypto = require('crypto');

const { hashPassword } = require('./auth');
const { getStore } = require('./blobs');

const STORE_NAME = 'spider-tv';
const DATA_KEY = 'data';

function nowIso() {
  return new Date().toISOString();
}

function emptyData() {
  return { version: 1, subscribers: [], updates: [] };
}

async function readData() {
  const raw = await getStore(STORE_NAME).get(DATA_KEY, { type: 'json' });
  if (!raw || typeof raw !== 'object') return emptyData();
  return {
    version: 1,
    subscribers: Array.isArray(raw.subscribers) ? raw.subscribers : [],
    updates: Array.isArray(raw.updates) ? raw.updates : [],
  };
}

async function writeData(data) {
  await getStore(STORE_NAME).setJSON(DATA_KEY, data);
}

/* ------------------------------- التحديثات ------------------------------- */

async function listUpdates() {
  const data = await readData();
  return data.updates
    .slice()
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

async function createUpdate({ title, body }) {
  const data = await readData();
  const update = {
    id: crypto.randomUUID(),
    title: String(title || '').trim(),
    body: String(body || '').trim(),
    createdAt: nowIso(),
  };
  data.updates.push(update);
  await writeData(data);
  return update;
}

async function deleteUpdate(id) {
  const data = await readData();
  const before = data.updates.length;
  data.updates = data.updates.filter((u) => u.id !== id);
  if (data.updates.length === before) return false;
  await writeData(data);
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

async function listSubscribers() {
  const data = await readData();
  return data.subscribers
    .slice()
    .sort((a, b) => String(a.username).localeCompare(String(b.username), 'en'))
    .map(publicSubscriber);
}

async function getSubscriberById(id) {
  const data = await readData();
  const sub = data.subscribers.find((s) => s.id === id);
  return sub ? publicSubscriber(sub) : null;
}

async function getSubscriberByUsername(username) {
  const data = await readData();
  const wanted = String(username || '').trim().toLowerCase();
  return data.subscribers.find((s) => s.usernameLower === wanted) || null;
}

async function usernameExists(username) {
  return Boolean(await getSubscriberByUsername(username));
}

async function createSubscriber({ username, password, m3uUrl }) {
  const data = await readData();
  const clean = String(username || '').trim();
  const sub = {
    id: crypto.randomUUID(),
    username: clean,
    usernameLower: clean.toLowerCase(),
    passwordHash: hashPassword(password),
    m3uUrl: String(m3uUrl || '').trim(),
    createdAt: nowIso(),
  };
  data.subscribers.push(sub);
  await writeData(data);
  return publicSubscriber(sub);
}

async function deleteSubscriber(id) {
  const data = await readData();
  const before = data.subscribers.length;
  data.subscribers = data.subscribers.filter((s) => s.id !== id);
  if (data.subscribers.length === before) return false;
  await writeData(data);
  return true;
}

module.exports = {
  STORE_NAME,
  DATA_KEY,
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
