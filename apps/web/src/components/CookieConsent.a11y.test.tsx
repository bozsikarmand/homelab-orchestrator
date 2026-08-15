import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { run } from 'axe-core';
import { CookieConsent } from './CookieConsent';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const defaults: Record<string, string> = {
        'cookieConsent.title': 'Cookie consent',
        'cookieConsent.message': 'We use cookies.',
        'cookieConsent.privacyLink': 'Learn more',
        'cookieConsent.accept': 'Accept all',
        'cookieConsent.decline': 'Decline optional',
        'cookieConsent.manage': 'Manage preferences',
        'cookieConsent.preferencesTitle': 'Cookie preferences',
        'cookieConsent.essentialLabel': 'Essential',
        'cookieConsent.essentialDescription': 'Required for login.',
        'cookieConsent.analyticsLabel': 'Analytics',
        'cookieConsent.analyticsDescription': 'Helps us improve.',
        'cookieConsent.marketingLabel': 'Marketing',
        'cookieConsent.marketingDescription': 'Used for offers.',
        'cookieConsent.savePreferences': 'Save preferences',
      };
      return defaults[key] || (options && (options.defaultValue as string)) || key;
    },
  }),
}));

describe('CookieConsent accessibility (F-P3-010 / F-P8-005)', () => {
  it('has no critical or serious axe violations', async () => {
    const { container } = render(
      <MemoryRouter>
        <CookieConsent />
      </MemoryRouter>
    );
    const results = await run(container);
    const violations = results.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(violations).toHaveLength(0);
  });
});
