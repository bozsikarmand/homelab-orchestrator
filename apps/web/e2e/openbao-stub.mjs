// OpenBao stub for e2e: MFA TOTP enrollment encrypts the seed via OpenBao
// Transit (F-P2-006, transit-only by design — local AES was removed). The
// e2e suite has no OpenBao, so /api/mfa/totp/enroll 500'd ("OpenBao Transit
// is not available") and the MFA section never rendered (found 2026-09-30).
//
// Implements exactly the surface the API client uses:
//   GET  /v1/sys/health                      -> healthy
//   GET  /v1/auth/token/lookup-self          -> non-root policies (the
//                                               factory then keeps the
//                                               configured token as-is)
//   POST /v1/transit/encrypt/:key            -> ciphertext = stub:<b64>
//   POST /v1/transit/decrypt/:key            -> plaintext back
// The secrets.openbao SystemConfig row pointing here is inserted by
// the e2e-tests CI job (and by docker/demo/api-start.sh in the demo stack)
// before the API starts.
//
// STUB_HOST / STUB_PORT override the bind address (default loopback), e.g.
// to run the stub in its own container. The reviewer demo stack
// (docker/demo/start.sh) uses the defaults, like the CI job.
import http from 'node:http';
import { URL } from 'node:url';

http
  .createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://x');
    const respond = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (u.pathname === '/v1/sys/health') return respond(200, { version: 'e2e-stub' });
    if (u.pathname === '/v1/auth/token/lookup-self') {
      return respond(200, { data: { policies: ['default'] } });
    }
    const enc = u.pathname.match(/^\/v1\/transit\/encrypt\//);
    const dec = u.pathname.match(/^\/v1\/transit\/decrypt\//);
    if (enc || dec) {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        try {
          const j = JSON.parse(body || '{}');
          if (enc) return respond(200, { data: { ciphertext: `stub:${j.plaintext}` } });
          const m = /^stub:(.*)$/.exec(j.ciphertext || '');
          return respond(200, { data: { plaintext: m ? m[1] : '' } });
        } catch {
          return respond(400, { errors: ['bad json'] });
        }
      });
      return;
    }
    respond(404, { errors: ['unknown stub path'] });
  })
  .listen(Number(process.env.STUB_PORT || 18200), process.env.STUB_HOST || '127.0.0.1');
