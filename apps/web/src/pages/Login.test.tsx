import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Login from './Login';

const mockLogin = vi.fn();
const mockRegister = vi.fn();
const mockVerifyMfa = vi.fn();
const mockLoginWithKeycloak = vi.fn();
const mockNavigate = vi.fn();

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    login: mockLogin,
    register: mockRegister,
    verifyMfa: mockVerifyMfa,
    loginWithKeycloak: mockLoginWithKeycloak,
    authMode: { mode: 'bootstrap' },
  }),
}));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (typeof options === 'object' && options?.defaultValue) return String(options.defaultValue);
      return key;
    },
  }),
}));

describe('Login page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders email and password inputs in bootstrap mode', () => {
    const { container } = render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    );
    expect(container.querySelector('input[type="email"]')).toBeInTheDocument();
    expect(container.querySelector('input[type="password"]')).toBeInTheDocument();
  });

  it('submits login credentials and navigates on success', async () => {
    mockLogin.mockResolvedValue({});

    const { container } = render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    );

    const emailInput = container.querySelector('input[type="email"]') as HTMLInputElement;
    const passwordInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    fireEvent.change(emailInput, { target: { value: 'test@example.com' } });
    fireEvent.change(passwordInput, { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    await waitFor(() => {
      expect(mockLogin).toHaveBeenCalledWith('test@example.com', 'password123');
      expect(mockNavigate).toHaveBeenCalledWith('/');
    });
  });

  it('shows MFA form when login returns mfaRequired', async () => {
    mockLogin.mockResolvedValue({ mfaRequired: true, userId: 'user-1' });

    const { container } = render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    );

    const emailInput = container.querySelector('input[type="email"]') as HTMLInputElement;
    const passwordInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    fireEvent.change(emailInput, { target: { value: 'test@example.com' } });
    fireEvent.change(passwordInput, { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    await waitFor(() => {
      expect(screen.getByText(/auth\.mfaRequired/i)).toBeInTheDocument();
    });
  });
});
