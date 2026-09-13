import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { run } from 'axe-core';
import Login from './Login';

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    login: vi.fn(),
    register: vi.fn(),
    verifyMfa: vi.fn(),
    loginWithKeycloak: vi.fn(),
    authMode: { mode: 'bootstrap' },
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (typeof options === 'object' && options?.defaultValue) return String(options.defaultValue);
      return key;
    },
  }),
}));

describe('Login page accessibility', () => {
  it('has no critical or serious axe violations in bootstrap mode', async () => {
    const { container } = render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    );

    const results = await run(container);
    const violations = results.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(violations).toHaveLength(0);
  });
});
