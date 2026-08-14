import { Router } from 'express';

export const legalRouter: Router = Router();

const PRIVACY_POLICY = `# Homelab Orchestrator Privacy Policy

_Last updated: 2026-08-14_

This privacy policy describes how **Homelab Orchestrator** processes personal data.

## 1. What data we process

- **Account data**: name, email address, hashed password, and organization membership.
- **Authentication data**: session tokens, refresh tokens, OIDC subject identifiers, and MFA credentials.
- **Infrastructure metadata**: server names, IP addresses, service configurations, job logs, backup metadata, and health-check results.
- **Usage data**: audit logs of actions performed in the application (who, what, when).
- **Optional billing data**: billing address and payment-method references (handled by Stripe; we do not store full payment details).

## 2. Purposes of processing

- To provide authentication and access control.
- To provision, monitor, and manage your homelab infrastructure.
- To run scheduled jobs such as backups, snapshots, and security scans.
- To maintain audit trails for security and compliance.
- To send service-related notifications (optional, via configured SMTP).

## 3. Legal basis

Processing is necessary to perform the service contract with you and to pursue our legitimate interests in securing and operating the platform.

## 4. Data retention

- **Audit logs**: retained for 90 days.
- **Job logs**: retained for 30 days.
- **Session/refresh tokens**: active until logout or expiry.
- **Backup metadata**: retained according to the configured backup retention policy.
- **Account data**: retained until the account is deleted.

## 5. Sub-processors

We rely on the following sub-processors configured by the instance operator:

- **Stripe** (optional): payment processing.
- **Cloudflare** (optional): DNS, tunnels, and access policies.
- **SMTP provider** (optional): email delivery.
- **Infrastructure providers**: Proxmox, Hetzner, DigitalOcean, AWS, or bare-metal hosts where your services run.

## 6. Your rights

You may request access to, correction of, or deletion of your personal data by contacting the operator of this Homelab Orchestrator instance.

## 7. Contact

For privacy questions, contact the administrator of this Homelab Orchestrator instance.
`;

legalRouter.get('/privacy', (_req, res) => {
  res.json({ content: PRIVACY_POLICY });
});
