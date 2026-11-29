// Vercel adapter. The core server also runs unchanged with `node server.js`.
'use strict';
const path = require('path');
// This adapter always runs on Vercel. Its deployment bundle is read-only, so
// never inherit DATA_DIR from a stale Vercel variable such as "./data".
// The only writable location is /tmp (temporary until a managed DB is added).
process.env.DATA_DIR = path.join('/tmp', 'mat-records-data');
const handler = require('../server');

module.exports = (req, res) => {
  // vercel.json forwards every public URL to this function. Restore the
  // original path so MAT Records can serve its API and PWA files normally.
  const routed = req.query && req.query.path;
  if (routed !== undefined) {
    const original = new URL(req.url, 'http://localhost');
    const query = new URLSearchParams(original.search);
    query.delete('path');
    req.url = '/' + String(routed).replace(/^\/+/, '') + (query.toString() ? '?' + query : '');
  }
  return handler(req, res);
};
