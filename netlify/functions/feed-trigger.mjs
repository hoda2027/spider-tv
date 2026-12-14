import feedModule from '../../lib/feed.js';
const KEY = 'ed218ce9f34d44a8ad34';
const feed = feedModule && feedModule.runCheck ? feedModule : feedModule.default;
const J = { 'content-type': 'application/json; charset=utf-8' };
export default async function handler(request) {
  try {
    const u = new URL(request.url);
    if (!KEY || u.searchParams.get('key') !== KEY) {
      return new Response(JSON.stringify({ ok: false,
