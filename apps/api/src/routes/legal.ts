import { Router } from 'express';

export const legalRouter: Router = Router();

const DPO_NAME = process.env.PRIVACY_DPO_NAME || '';
const DPO_EMAIL = process.env.PRIVACY_DPO_EMAIL || '';
const ADMIN_EMAIL = process.env.PRIVACY_ADMIN_EMAIL || '';

function contactSection(): string {
  const lines: string[] = [];
  if (DPO_NAME || DPO_EMAIL) {
    lines.push(
      `- **Data protection contact**: ${DPO_NAME || 'DPO'}${DPO_EMAIL ? ` <${DPO_EMAIL}>` : ''}`
    );
  }
  if (ADMIN_EMAIL) {
    lines.push(`- **Instance administrator**: <${ADMIN_EMAIL}>`);
  }
  if (lines.length === 0) {
    lines.push(
      'For privacy questions, contact the administrator of this Homelab Orchestrator instance.'
    );
  }
  return lines.join('\n');
}

const PRIVACY_POLICY = `# Homelab Orchestrator Privacy Policy

_Last updated: 2026-08-15_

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

Where the instance uses optional analytics or marketing cookies, your consent is requested via the cookie banner. Essential cookies and local storage are used under the same contract/legitimate-interest basis required to operate the service.

## 4. Data retention

Retention periods are enforced by automated jobs that run on the instance:

- **Audit logs**: retained for up to 90 days by default. The daily \`anonymize-audit-logs\` job strips personally identifiable fields (email, IP address, user agent) from older records. Organization admins may configure a shorter retention period; it is capped by the instance operator.
- **Job logs**: retained for 30 days.
- **Session/refresh tokens**: active until logout or expiry.
- **Backup metadata**: retained according to the configured backup retention policy.
- **Account data**: retained until the account is deleted.
- **Data exports**: automatically deleted after 7 days by the \`export-cleanup\` job.

## 5. Cookies and tracking

The application stores a cookie consent record in the browser's local storage. Essential features (authentication state, language, theme) do not rely on third-party cookies. Optional analytics or marketing cookies, if enabled by the instance operator, are blocked until you grant consent through the cookie banner.

## 6. Sub-processors

We rely on the following sub-processors configured by the instance operator:

- **Stripe** (optional): payment processing.
- **Cloudflare** (optional): DNS, tunnels, and access policies.
- **SMTP provider** (optional): email delivery.
- **Infrastructure providers**: Proxmox, Hetzner, DigitalOcean, AWS, or bare-metal hosts where your services run.

## 7. Your rights

You may request access to, correction of, or deletion of your personal data by contacting the operator of this Homelab Orchestrator instance.

## 8. Contact

${contactSection()}
`;

const TERMS_OF_SERVICE = `# Homelab Orchestrator Terms of Service

_Last updated: 2026-08-15_

## 1. Acceptance of terms

By accessing or using this Homelab Orchestrator instance, you agree to these Terms of Service. If you do not agree, do not use the service.

## 2. Description of service

Homelab Orchestrator is a self-hosted infrastructure management platform. The operator of this instance controls the deployment, configuration, and data processing.

## 3. User accounts

You must provide accurate information when creating an account. You are responsible for maintaining the confidentiality of your credentials and for all activities under your account.

## 4. Acceptable use

You agree not to use the platform to:
- violate applicable laws or regulations;
- attack, disrupt, or gain unauthorized access to systems;
- store or process data you are not authorized to process.

## 5. Data and infrastructure

You retain ownership of your infrastructure configuration and data. The operator may restrict access or terminate accounts that violate these terms or threaten platform security.

## 6. Disclaimers

The service is provided "as is" without warranties of any kind. The operator is not liable for data loss, service interruption, or damages arising from your use of the platform, except where prohibited by law.

## 7. Termination

The operator may suspend or terminate access at any time for violations of these terms or operational necessity.

## 8. Changes to terms

The operator may update these terms. Continued use after changes constitutes acceptance.

## 9. Contact

For questions about these terms, contact the administrator of this Homelab Orchestrator instance.
`;

const DATA_PROCESSING_AGREEMENT = `# Homelab Orchestrator Data Processing Agreement

_Last updated: 2026-08-15_

This Data Processing Agreement ("DPA") supplements the Terms of Service and Privacy Policy for instances of Homelab Orchestrator that process personal data on behalf of users.

## 1. Roles

The operator of this Homelab Orchestrator instance acts as a data controller for platform account data. Where the operator processes personal data on your instructions for your infrastructure, the operator acts as a data processor.

## 2. Data processing instructions

Personal data is processed only to provide the infrastructure management services, including authentication, provisioning, monitoring, backups, audit logging, and notifications configured by you.

## 3. Sub-processors

The platform may use the sub-processors listed in the Privacy Policy. You consent to the use of these sub-processors when you use the corresponding integrations.

## 4. Security measures

The operator implements appropriate technical and organizational measures, including:
- encrypted storage of credentials and secrets;
- role-based access control;
- audit logging of administrative actions;
- regular security updates.

## 5. Data subject rights

The operator assists in responding to requests from data subjects to exercise their rights under applicable data protection law, including access, correction, deletion, and portability.

## 6. Data retention and deletion

Personal data is retained as described in the Privacy Policy. Upon account deletion or termination of services, personal data is deleted or anonymized, except where retention is required by law.

## 7. Audit and compliance

The operator maintains audit logs of processing activities and makes reasonable information available to demonstrate compliance with this DPA.

## 8. Contact

For questions about this DPA, contact the administrator of this Homelab Orchestrator instance.
`;

const ACCESSIBILITY_STATEMENT = `# Homelab Orchestrator Accessibility Statement

_Last updated: 2026-08-15_

Homelab Orchestrator aims to conform to **WCAG 2.2 Level AA**. This statement applies to the web interface of this self-hosted instance.

## 1. Measures we take

- Automated accessibility scans with axe-core are run as part of the test suite for key public pages and components.
- UI components use semantic HTML, ARIA landmarks, and keyboard-focusable controls.
- Color contrast is checked against WCAG AA requirements.

## 2. Known limitations

- Some infrastructure diagrams and monitoring charts rely on canvas/SVG rendering and may require alternative text or data tables.
- Third-party service configuration pages may embed external content outside our control.

## 3. Feedback

If you encounter an accessibility barrier, contact the administrator of this Homelab Orchestrator instance.
`;

legalRouter.get('/privacy', (_req, res) => {
  res.json({ content: PRIVACY_POLICY });
});

legalRouter.get('/terms', (_req, res) => {
  res.json({ content: TERMS_OF_SERVICE });
});

legalRouter.get('/dpa', (_req, res) => {
  res.json({ content: DATA_PROCESSING_AGREEMENT });
});

legalRouter.get('/accessibility', (_req, res) => {
  res.json({ content: ACCESSIBILITY_STATEMENT });
});
