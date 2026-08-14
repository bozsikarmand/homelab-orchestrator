import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import { TerraformRunner } from './runner.js';

describe('TerraformRunner', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp('/tmp/tf-runner-test-');
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe('writeBackendConfig', () => {
    const originalEnv = process.env.TF_BACKEND_PG_CONN_STR;

    afterEach(() => {
      if (originalEnv === undefined) {
        delete process.env.TF_BACKEND_PG_CONN_STR;
      } else {
        process.env.TF_BACKEND_PG_CONN_STR = originalEnv;
      }
    });

    it('writes a PostgreSQL backend block when TF_BACKEND_PG_CONN_STR is set', async () => {
      process.env.TF_BACKEND_PG_CONN_STR = 'postgres://user:pass@localhost/db';
      const runner = new TerraformRunner();
      await runner.writeBackendConfig(tmpDir, 'tf_state_svc_1');

      const backendTf = await fs.readFile(path.join(tmpDir, 'backend.tf'), 'utf-8');
      expect(backendTf).toContain('backend "pg"');
      expect(backendTf).toContain('schema_name = "tf_state_svc_1"');
    });
  });
});
