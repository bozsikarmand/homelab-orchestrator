// Test environment setup — runs before all tests.
// Required because jwt.ts and config.ts throw at import time if env vars are missing.

process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long!!';
process.env.NODE_ENV = 'test';
process.env.CONFIG_ENCRYPTION_KEY = 'test-encryption-key-32-chars!!!';
process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
process.env.DATABASE_SSL_MODE = 'disable';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'fatal';
