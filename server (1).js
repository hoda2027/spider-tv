'use strict';

/**
 * مدخل Netlify Function: بيلف تطبيق Express كله (نفس المسارات والصفحات)
 * ويرجّع response عادي لـ Netlify.
 *
 * ملاحظة: Netlify بيحوّل كل الطلبات للفانكشن دي عن طريق rewrite في netlify.toml،
 * فبنضبط المسار من rawUrl عشان Express يشوف /me و /admin زي ما المستخدم طلبهم.
 */

const serverless = require('serverless-http');
const app = require('../../app');

const handle = serverless(app);

const FUNCTION_PREFIX = '/.netlify/functions/';

function normalizeEvent(event) {
  const rawUrl = event.rawUrl || event.rawURL || '';
  let pathname = event.path || event.rawPath || '/';
  let query = event.rawQuery || '';

  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (pathname.startsWith(FUNCTION_PREFIX) && !parsed.pathname.startsWith(FUNCTION_PREFIX)) {
        pathname = parsed.pathname;
      }
      if (!query) query = parsed.search.replace(/^\?/, '');
    } catch (err) {
      /* لو الرابط مش صالح، بنكمل بالمسار اللي إحنا شايفينه */
    }
  }

  return {
    ...event,
    path: pathname,
    rawPath: pathname,
    requestPath: pathname,
    rawQuery: query,
  };
}

exports.handler = async (event, context) => handle(normalizeEvent(event), context);
