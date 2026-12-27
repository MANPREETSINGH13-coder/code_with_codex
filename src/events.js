export function createEventHub() {
  const clients = new Set();
  function send(res, type, data) {
    if (res.destroyed || res.writableEnded) return false;
    return res.write('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n');
  }
  const heartbeat = setInterval(() => {
    for (const res of clients) {
      if (res.destroyed || !res.write(': heartbeat\n\n')) { clients.delete(res); res.destroy(); }
    }
  }, 20000);
  heartbeat.unref();
  return {
    subscribe(req, res, status) {
      if (clients.size >= 50) { res.writeHead(503); res.end(); return; }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      clients.add(res);
      send(res, 'connected', status);
      req.on('close', () => clients.delete(res));
    },
    publish(type, data) {
      for (const res of clients) {
        if (!send(res, type, data)) { clients.delete(res); res.destroy(); }
      }
    },
    close() {
      clearInterval(heartbeat);
      for (const res of clients) res.end();
      clients.clear();
    }
  };
}
