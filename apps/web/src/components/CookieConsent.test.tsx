import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { CookieConsent } from './CookieConsent';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const defaults: Record<string, string> = {
        'cookieConsent.title': 'Cookie consent',
        'cookieConsent.message': 'We use cookies.',
        'cookieConsent.privacyLink': 'Learn more',
        'cookieConsent.accept': 'Accept',
        'cookieConsent.decline': 'Decline',
      };
      return defaults[key] || (options && (options.defaultValue as string)) || key;
    },
  }),
}));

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

  it('hides the banner after accepting', () => {
    render(
      <MemoryRouter>
        <CookieConsent />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: /accept/i }));
    expect(screen.queryByRole('region', { name: /cookie consent/i })).not.toBeInTheDocument();
    expect(localStorage.getItem('homelab-cookie-consent')).toBe('accepted');
  });

  it('hides the banner after declining', () => {
    render(
      <MemoryRouter>
        <CookieConsent />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: /decline/i }));
    expect(screen.queryByRole('region', { name: /cookie consent/i })).not.toBeInTheDocument();
    expect(localStorage.getItem('homelab-cookie-consent')).toBe('declined');
  });
});

describe('useCookieConsent', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('reads the existing decision from localStorage', () => {
    localStorage.setItem('homelab-cookie-consent', 'accepted');
    render(
      <MemoryRouter>
        <CookieConsent />
      </MemoryRouter>
    );
    expect(screen.queryByRole('region', { name: /cookie consent/i })).not.toBeInTheDocument();
  });
});
