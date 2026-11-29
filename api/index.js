// Vercel adapter. The core server also runs unchanged with `node server.js`.
'use strict';
const path = require('path');
// This adapter always runs on Vercel. Set the only writable location before
// loading the core server, even if Vercel's environment marker is absent.
if (!process.env.DATA_DIR) process.env.DATA_DIR = path.join('/tmp', 'mat-records-data');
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
