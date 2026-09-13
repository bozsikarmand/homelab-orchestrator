import { describe, it, expect } from 'vitest';
import { validateImageRef, parseEnvVars } from './deploy.js';
import { AppError } from '../../middleware/error.js';

describe('app deploy input validation (F-P2-002 / F-P2-016)', () => {
  describe('validateImageRef', () => {
    it('accepts valid OCI references', () => {
      for (const ref of [
        'alpine:latest',
        'docker.io/library/nginx:1.27',
        'ghcr.io/org/app:main',
        'localhost:5000/myapp:latest',
        'registry.example.com:8080/group/app:1.0.0',
        'myapp@sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
      ]) {
        expect(() => validateImageRef(ref)).not.toThrow();
      }
    });

    it('rejects command-injection payloads', () => {
      for (const ref of [
        'alpine; id > /tmp/pwned',
        'alpine && rm -rf /',
        'alpine | cat /etc/passwd',
        'alpine`id`',
        'alpine$(id)',
        'alpine > /tmp/out',
        'alpine < /etc/passwd',
        'alpine\nid',
      ]) {
        expect(() => validateImageRef(ref)).toThrow(AppError);
      }
    });

    it('rejects refs starting with a dash', () => {
      expect(() => validateImageRef('-evil')).toThrow(AppError);
    });
  });

  describe('parseEnvVars', () => {
    it('returns validated KEY=VALUE pairs', () => {
      const out = parseEnvVars('FOO=bar\nBAZ=qux');
      expect(out).toEqual(['FOO=bar', 'BAZ=qux']);
    });

    it('rejects keys with invalid characters', () => {
      expect(() => parseEnvVars('FOO;BAR=1')).toThrow(AppError);
      expect(() => parseEnvVars('1INVALID=1')).toThrow(AppError);
      expect(() => parseEnvVars('NO VALUE')).toThrow(AppError);
    });

    it('rejects malformed lines without an equals sign', () => {
      expect(() => parseEnvVars('FOO=bar\nmalformed')).toThrow(AppError);
    });

    it('rejects values containing null bytes', () => {
      expect(() => parseEnvVars('FOO=bar\0baz')).toThrow(AppError);
    });

    it('preserves values that contain special shell characters', () => {
      const out = parseEnvVars('FOO=bar;baz');
      expect(out).toEqual(['FOO=bar;baz']);
    });
  });
});
