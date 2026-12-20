const express = require('express');
const crypto = require('crypto');
const os = require('os');
const Redis = require('ioredis');

const app = express();
app.use(express.json());

const PORT = Number(process.env.PORT || 3000);
const REDIS_URL = process.env.REDIS_URL || '';
const SESSION_TTL = Number(process.env.SESSION_TTL_SECONDS || 3600);
const memoryStore = new Map();

let redis = null;
if (REDIS_URL) {
  redis = new Redis(REDIS_URL, {
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
    retryStrategy: (times) => Math.min(times * 500, 3000),
  });
  redis.on('connect', () => console.log('Connected to Redis/Valkey'));
  redis.on('error', (err) => console.error('Redis error:', err.message));
}

const getStoreMode = () => (redis && redis.status === 'ready' ? 'redis' : 'memory');

const healthHandler = (_req, res) => {
  res.status(200).json({
    service: 'auth',
    status: 'ok',
    store: getStoreMode(),
    servedBy: os.hostname(),
    timestamp: new Date().toISOString(),
  });
};

app.get('/health', healthHandler);
app.get('/api/auth/health', healthHandler);
app.get('/api/auth/ping', (_req, res) => res.json({ service: 'auth', ok: true, servedBy: os.hostname() }));

app.get('/api/auth/info', (_req, res) => {
  res.json({
    service: 'auth',
    version: '1.0.0',
    store: getStoreMode(),
    secretConfigured: Boolean(process.env.AUTH_SECRET),
    servedBy: os.hostname(),
  });
});

app.post('/api/auth/login', async (req, res) => {
  const { username, password, email } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: 'username and password are required' });
  }

  const token = crypto.randomBytes(24).toString('hex');
  const session = {
    userId: crypto.createHash('sha256').update(username).digest('hex').slice(0, 12),
    username,
    email: email || `${username}@example.local`,
    createdAt: new Date().toISOString(),
    createdOn: os.hostname(),
  };

  try {
    if (getStoreMode() === 'redis') {
      await redis.set(`session:${token}`, JSON.stringify(session), 'EX', SESSION_TTL);
    } else {
      memoryStore.set(token, session);
    }
    return res.status(201).json({
      token,
      expiresIn: SESSION_TTL,
      store: getStoreMode(),
      servedBy: os.hostname(),
      user: session,
    });
  } catch (err) {
    console.error('Login store error:', err.message);
    return res.status(500).json({ error: 'Failed to persist session' });
  }
});

app.get('/api/auth/verify', async (req, res) => {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return res.status(401).json({ valid: false, error: 'Missing Bearer token' });

  try {
    let session = null;
    if (getStoreMode() === 'redis') {
      const raw = await redis.get(`session:${token}`);
      session = raw ? JSON.parse(raw) : null;
    } else {
      session = memoryStore.get(token) || null;
    }
    if (!session) return res.status(401).json({ valid: false, error: 'Invalid or expired session' });

    return res.json({ valid: true, store: getStoreMode(), verifiedBy: os.hostname(), user: session });
  } catch (err) {
    console.error('Verify error:', err.message);
    return res.status(500).json({ valid: false, error: 'Session lookup failed' });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return res.status(400).json({ error: 'Missing Bearer token' });

  if (getStoreMode() === 'redis') await redis.del(`session:${token}`);
  memoryStore.delete(token);
  return res.json({ loggedOut: true, servedBy: os.hostname() });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`auth-service listening on port ${PORT}`);
});

const shutdown = () => {
  console.log('SIGTERM received, shutting down auth-service...');
  server.close(async () => {
    if (redis) await redis.quit().catch(() => {});
    process.exit(0);
  });
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);