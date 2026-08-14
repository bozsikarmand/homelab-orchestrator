import { describe, it, expect } from 'vitest';
import request from 'supertest';
import express from 'express';
import { legalRouter } from './legal.js';

describe('legalRouter', () => {
  const app = express();
  app.use('/legal', legalRouter);

  it.each([
    { path: '/privacy', expected: 'Privacy Policy' },
    { path: '/terms', expected: 'Terms of Service' },
    { path: '/dpa', expected: 'Data Processing Agreement' },
  ])('serves $expected at $path', async ({ path, expected }) => {
    const res = await request(app).get(`/legal${path}`);
    expect(res.status).toBe(200);
    expect(res.body.content).toContain(expected);
  });

  it('covers GDPR-required topics in the privacy policy', async () => {
    const res = await request(app).get('/legal/privacy');
    expect(res.status).toBe(200);
    const content = res.body.content as string;
    expect(content).toContain('data we process');
    expect(content).toContain('Purposes');
    expect(content).toContain('retention');
    expect(content).toContain('Sub-processors');
    expect(content).toContain('rights');
    expect(content).toContain('Contact');
  });
});
