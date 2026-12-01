import { randomUUID } from 'node:crypto';

export function createEventHub() {
  const clients = new Map();
  let sequence = 0;

  function connect(req, res, user) {
    const id = randomUUID();
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(`retry: 3000\nevent: connected\ndata: ${JSON.stringify({ userId: user.id, connectedAt: new Date().toISOString() })}\n\n`);
    const client = { id, res, userId: user.id };
    clients.set(id, client);
    const remove = () => clients.delete(id);
    req.on('close', remove);
    res.on('close', remove);
  }

  function publish(type, payload, recipientIds = null) {
    sequence += 1;
    const frame = `id: ${sequence}\nevent: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of clients.values()) {
      if (recipientIds && !recipientIds.includes(client.userId)) continue;
      if (!client.res.writableEnded) client.res.write(frame);
    }
  }

  const heartbeat = setInterval(() => {
    for (const client of clients.values()) {
      if (!client.res.writableEnded) client.res.write(`: heartbeat ${Date.now()}\n\n`);
    }
  }, 25_000);
  heartbeat.unref();

  function close() {
    clearInterval(heartbeat);
    for (const client of clients.values()) client.res.end();
    clients.clear();
  }

  return { connect, publish, close, get clientCount() { return clients.size; } };
}

