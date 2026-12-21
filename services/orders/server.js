const express = require('express');
const crypto = require('crypto');
const os = require('os');

const app = express();
app.use(express.json());

const PORT = Number(process.env.PORT || 3000);
const AUTH_URL = (process.env.AUTH_URL || 'http://auth:3000').replace(/\/$/, '');
const NOTIFICATIONS_URL = (process.env.NOTIFICATIONS_URL || 'http://notifications:3000').replace(/\/$/, '');

const orders = [];

const healthHandler = (_req, res) => {
  res.status(200).json({
    service: 'orders',
    status: 'ok',
    
    authTarget: AUTH_URL,
    notificationsTarget: NOTIFICATIONS_URL,
    servedBy: os.hostname(),
    timestamp: new Date().toISOString(),
  });
};

app.get('/health', healthHandler);
app.get('/api/orders/health', healthHandler);
app.get('/api/orders/ping', (_req, res) => res.json({ service: 'orders', ok: true, servedBy: os.hostname() }));

const VERSION = "v2";
app.get("/api/orders/version", (req, res) =>
  res.json({ service: "orders", version: VERSION })
);

app.get('/api/orders', (_req, res) => {
  res.json({ count: orders.length, servedBy: os.hostname(), orders });
});

app.get('/api/orders/:id', (req, res) => {
  const order = orders.find((o) => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  return res.json({ order, servedBy: os.hostname() });
});

app.post('/api/orders', async (req, res) => {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authorization Bearer token required' });
  }

  let authData;
  try {
    const authRes = await fetch(`${AUTH_URL}/api/auth/verify`, {
      headers: { Authorization: authHeader },
      signal: AbortSignal.timeout(3000),
    });
    if (!authRes.ok) {
      return res.status(401).json({ error: 'Token rejected by auth-service' });
    }
    authData = await authRes.json();
  } catch (err) {
    console.error('Auth service call failed:', err.message);
    return res.status(503).json({ error: 'auth-service unreachable', target: AUTH_URL });
  }

  const { item, amount } = req.body || {};
  if (!item || typeof amount !== 'number') {
    return res.status(400).json({ error: 'item (string) and amount (number) are required' });
  }

  const order = {
    id: `ord-${crypto.randomUUID().slice(0, 8)}`,
    userId: authData.user.userId,
    username: authData.user.username,
    item,
    amount,
    status: 'CONFIRMED',
    verifiedBy: authData.verifiedBy,
    servedBy: os.hostname(),
    createdAt: new Date().toISOString(),
  };
  orders.push(order);

  let notification = { status: 'skipped' };
  try {
    const notifyRes = await fetch(`${NOTIFICATIONS_URL}/api/notifications/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: authData.user.email,
        orderId: order.id,
        message: `Order ${order.id} (${item}) confirmed for $${amount}`,
      }),
      signal: AbortSignal.timeout(3000),
    });
    notification = notifyRes.ok
      ? { status: 'sent', detail: await notifyRes.json() }
      : { status: 'failed', httpStatus: notifyRes.status };
  } catch (err) {
    console.error('Notifications service call failed:', err.message);
    notification = { status: 'unreachable', error: err.message };
  }

  return res.status(201).json({ order, notification });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`orders-service listening on port ${PORT}`);
});

const shutdown = () => {
  console.log('SIGTERM received, shutting down orders-service...');
  server.close(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);