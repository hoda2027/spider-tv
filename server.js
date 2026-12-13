'use strict';

/**
 * تشغيل محلي بس: node server.js
 * على Netlify الموقع بيشتغل من netlify/functions/server.js، والملف ده مش مستخدم هناك.
 */

const app = require('./app');

const PORT = Number(process.env.PORT) || 3000;

app.listen(PORT, () => {
  console.log(`[SPIDER TV] شغال على http://localhost:${PORT}`);
  console.log('[SPIDER TV] التخزين: Netlify Blobs (أو ملف محلي في data/ وقت التطوير)');
});
