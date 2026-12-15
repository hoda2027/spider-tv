'use strict';

const fs = require('fs');
const path = require('path');

const file = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(__dirname, '..', 'data', 'data.json');

if (fs.existsSync(file)) {
  fs.unlinkSync(file);
  console.log(`تم مسح ملف البيانات: ${file}`);
} else {
  console.log(`مفيش ملف بيانات أصلاً: ${file}`);
}
