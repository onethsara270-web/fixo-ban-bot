'use strict';
const http = require('http');

function startHealthServer(port, pb) {
  const server = http.createServer((req, res) => {
    if (req.url === '/health' || req.url === '/') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        ok: true,
        app: 'fixo-pairban',
        banned: pb.banned.size,
        flagged: pb.flagged.size,
        pairs: pb.pairs.length,
        uptime: Math.floor(process.uptime())
      }));
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(port, '0.0.0.0');
  return server;
}

module.exports = { startHealthServer };
