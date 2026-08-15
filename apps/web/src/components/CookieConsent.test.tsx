import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { CookieConsent, useCookieConsent } from './CookieConsent';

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
        'cookieConsent.analyticsLabel': 'Analytics',
        'cookieConsent.marketingLabel': 'Marketing',
        'cookieConsent.savePreferences': 'Save preferences',
      };
      return defaults[key] || (options && (options.defaultValue as string)) || key;
    },
  }),
}));

function TestHarness() {
  const { consent, acceptAll, declineAll, updateCategories } = useCookieConsent();
  return (
    <div>
      <CookieConsent />
      <div data-testid="consent-json">{consent ? JSON.stringify(consent) : 'none'}</div>
      <button onClick={() => acceptAll()}>Harness accept all</button>
      <button onClick={() => declineAll()}>Harness decline all</button>
      <button onClick={() => updateCategories({ analytics: true, marketing: false })}>
        Harness analytics only
      </button>
    </div>
  );
}

describe('CookieConsent', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('renders the banner when no decision is stored', () => {
    render(
      <MemoryRouter>
        <CookieConsent />
      </MemoryRouter>
    );
    expect(screen.getByRole('region', { name: /cookie consent/i })).toBeInTheDocument();
    expect(screen.getByText('We use cookies.')).toBeInTheDocument();
  });

  it('records a structured consent record with all categories when accepted', () => {
    render(
      <MemoryRouter>
        <CookieConsent />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: /accept all/i }));
    expect(screen.queryByRole('region', { name: /cookie consent/i })).not.toBeInTheDocument();

    const stored = JSON.parse(localStorage.getItem('homelab-cookie-consent-v2') || '{}');
    expect(stored.essential).toBe(true);
    expect(stored.analytics).toBe(true);
    expect(stored.marketing).toBe(true);
    expect(stored.version).toBe('1');
    expect(stored.timestamp).toBeDefined();
  });

  it('records essential-only consent when declined', () => {
    render(
      <MemoryRouter>
        <CookieConsent />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: /decline optional/i }));

    const stored = JSON.parse(localStorage.getItem('homelab-cookie-consent-v2') || '{}');
    expect(stored.essential).toBe(true);
    expect(stored.analytics).toBe(false);
    expect(stored.marketing).toBe(false);
  });

  it('supports granular preferences', () => {
    render(
      <MemoryRouter>
        <CookieConsent />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: /manage preferences/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /analytics/i }));
    fireEvent.click(screen.getByRole('button', { name: /save preferences/i }));

    const stored = JSON.parse(localStorage.getItem('homelab-cookie-consent-v2') || '{}');
    expect(stored.essential).toBe(true);
    expect(stored.analytics).toBe(true);
    expect(stored.marketing).toBe(false);
  });

  it('hides the banner when a previous consent record exists', () => {
    localStorage.setItem(
      'homelab-cookie-consent-v2',
      JSON.stringify({ version: '1', timestamp: new Date().toISOString(), essential: true })
    );
    render(
      <MemoryRouter>
        <CookieConsent />
      </MemoryRouter>
    );
    expect(screen.queryByRole('region', { name: /cookie consent/i })).not.toBeInTheDocument();
  });

  it('migrates legacy accepted decision to a structured record', () => {
    localStorage.setItem('homelab-cookie-consent', 'accepted');
    render(
      <MemoryRouter>
        <CookieConsent />
      </MemoryRouter>
    );
    expect(screen.queryByRole('region', { name: /cookie consent/i })).not.toBeInTheDocument();
    const stored = JSON.parse(localStorage.getItem('homelab-cookie-consent-v2') || '{}');
    expect(stored.analytics).toBe(true);
    expect(localStorage.getItem('homelab-cookie-consent')).toBeNull();
  });

  describe('useCookieConsent', () => {
    it('exposes acceptAll, declineAll, and updateCategories helpers', () => {
      render(
        <MemoryRouter>
          <TestHarness />
        </MemoryRouter>
      );
      fireEvent.click(screen.getByRole('button', { name: /harness analytics only/i }));
      expect(screen.getByTestId('consent-json').textContent).toContain('"analytics":true');
      expect(screen.getByTestId('consent-json').textContent).toContain('"marketing":false');
    });
  });
});
