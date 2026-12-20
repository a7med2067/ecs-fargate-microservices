const express = require('express');
const crypto = require('crypto');
const os = require('os');

const app = express();
app.use(express.json());

const PORT = Number(process.env.PORT || 3000);
const notifications = [];

const healthHandler = (_req, res) => {
  res.status(200).json({
    service: 'notifications',
    status: 'ok',
    servedBy: os.hostname(),
    timestamp: new Date().toISOString(),
  });
};

app.get('/health', healthHandler);
app.get('/api/notifications/health', healthHandler);
app.get('/api/notifications/ping', (_req, res) => res.json({ service: 'notifications', ok: true, servedBy: os.hostname() }));

app.get('/api/notifications', (_req, res) => {
  res.json({ count: notifications.length, servedBy: os.hostname(), notifications });
});

app.get('/api/notifications/:id', (req, res) => {
  const item = notifications.find((n) => n.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'Notification not found' });
  return res.json({ notification: item, servedBy: os.hostname() });
});

app.post('/api/notifications/send', (req, res) => {
  const { to, message, orderId } = req.body || {};
  if (!to || !message) {
    return res.status(400).json({ error: 'to and message are required' });
  }

  const record = {
    id: `ntf-${crypto.randomUUID().slice(0, 8)}`,
    to,
    orderId: orderId || null,
    message,
    channel: 'email-simulated',
    sentBy: os.hostname(),
    sentAt: new Date().toISOString(),
  };
  notifications.push(record);
  console.log(`[NOTIFY] ${record.id} -> ${to}: ${message}`);
  return res.status(201).json(record);
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`notifications-service listening on port ${PORT}`);
});

const shutdown = () => {
  console.log('SIGTERM received, shutting down notifications-service...');
  server.close(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);