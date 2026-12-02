'use strict';
const http = require('http');

function startHealthServer(port, tenantManager) {
  const server = http.createServer((req, res) => {
    if (req.url === '/health' || req.url === '/') {
      const tenants = tenantManager.list();
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        ok: true,
        app: 'fixo-pairban',
        tenants: tenants.length,
        connected: tenants.filter(t => t.status === 'connected').length,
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
