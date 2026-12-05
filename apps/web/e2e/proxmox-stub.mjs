// Proxmox API stub for the e2e setup wizard. /api/setup/provider validates
// connectivity (provider.testConnection() → GET {endpoint}/api2/json/nodes),
// so the e2e suite needs a reachable endpoint; pve.invalid can never
// connect and the whole MFA spec failed in setup (first real self-hosted
// e2e run, 2026-09-30). Plain HTTP — the test config points here with
// insecureTls, which only matters for TLS.
//
// STUB_HOST / STUB_PORT override the bind address (default loopback), e.g.
// to run the stub in its own container. The reviewer demo stack
// (docker/demo/start.sh) uses the defaults, like the CI job.
import http from 'node:http';

http
  .createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url?.includes('/nodes')) {
      res.end(JSON.stringify({ data: [{ node: 'e2e-node' }] }));
      return;
    }
    res.end(JSON.stringify({ data: [] }));
  })
  .listen(Number(process.env.STUB_PORT || 18006), process.env.STUB_HOST || '127.0.0.1');
