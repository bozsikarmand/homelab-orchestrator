#!/usr/bin/env node
// Completes the first-run setup wizard through the public setup API, so a
// reviewer can log in straight away. Used by docker/demo/start.sh; it can
// also be run against any fresh local API:
//
//   API_URL=http://localhost:3001 node scripts/demo-seed.mjs
//
// The provider step points at the Proxmox stub (apps/web/e2e/proxmox-stub.mjs).
// Credentials are demo-only defaults; override them with DEMO_ADMIN_EMAIL and
// DEMO_ADMIN_PASSWORD. Idempotent: exits 0 if setup is already complete.

const API_URL = (process.env.API_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
const PROXMOX_STUB_URL = process.env.PROXMOX_STUB_URL || 'http://127.0.0.1:18006';
const ADMIN = {
  name: process.env.DEMO_ADMIN_NAME || 'Demo Admin',
  email: process.env.DEMO_ADMIN_EMAIL || 'demo@example.com',
  password: process.env.DEMO_ADMIN_PASSWORD || 'demo-reviewer-only-2026',
  orgName: process.env.DEMO_ORG_NAME || 'Demo Org',
};

async function waitForApi(timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${API_URL}/health/live`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`API at ${API_URL} did not become healthy within ${timeoutMs / 1000}s`);
}

async function post(path, body) {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { ok: res.ok, status: res.status, text: await res.text() };
}

async function step(name, path, body, tolerate) {
  const r = await post(path, body);
  if (!r.ok && !(tolerate && r.text.includes(tolerate))) {
    throw new Error(`setup ${name} failed (${r.status}): ${r.text}`);
  }
  console.log(`demo-seed: ${name} ok`);
}

async function main() {
  await waitForApi();
  const status = await (await fetch(`${API_URL}/api/setup/status`)).json();
  if (status.isComplete) {
    console.log('demo-seed: setup already complete, nothing to do');
    return;
  }

  await step('welcome', '/api/setup/welcome');
  await step('provider', '/api/setup/provider', {
    type: 'PROXMOX',
    name: 'demo-proxmox-stub',
    region: 'demo',
    credentials: {
      endpoint: PROXMOX_STUB_URL,
      tokenId: 'demo@pve!stub',
      tokenSecret: 'stub',
      insecureTls: true,
    },
  });
  // A resumed partial setup may already have the admin.
  await step('admin', '/api/setup/admin', ADMIN, 'Admin user already exists');
  await step('complete', '/api/setup/complete');

  console.log('');
  console.log('demo-seed: setup complete. Log in with the demo account:');
  console.log(`  email:    ${ADMIN.email}`);
  console.log(`  password: ${ADMIN.password}`);
}

main().catch((err) => {
  console.error(`demo-seed: ${err.message}`);
  process.exit(1);
});
