import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Login from './Login';

const mockLogin = vi.fn();
const mockRegister = vi.fn();
const mockVerifyMfa = vi.fn();
const mockLoginWithKeycloak = vi.fn();
const mockNavigate = vi.fn();

let mockAuthMode = { mode: 'bootstrap' };

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    login: mockLogin,
    register: mockRegister,
    verifyMfa: mockVerifyMfa,
    loginWithKeycloak: mockLoginWithKeycloak,
    authMode: mockAuthMode,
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
    mockAuthMode = { mode: 'bootstrap' };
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

  it('shows the keycloak sign-in button in keycloak mode', () => {
    mockAuthMode = { mode: 'keycloak' };
    render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    );
    expect(screen.getByText('auth.signInKeycloak')).toBeInTheDocument();
    expect(screen.queryByLabelText('auth.email')).toBeNull();

    fireEvent.click(screen.getByText('auth.signInKeycloak'));
    expect(mockLoginWithKeycloak).toHaveBeenCalledTimes(1);
  });

  it('registers a new account and navigates on success', async () => {
    mockRegister.mockResolvedValue({});
    const { container } = render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByText('auth.noAccount'));
    const nameInput = container.querySelector('#name') as HTMLInputElement;
    expect(nameInput).toBeInTheDocument();

    fireEvent.change(nameInput, { target: { value: 'New User' } });
    fireEvent.change(container.querySelector('input[type="email"]') as Element, {
      target: { value: 'new@example.com' },
    });
    fireEvent.change(container.querySelector('input[type="password"]') as Element, {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /auth\.register/i }));

    await waitFor(() => {
      expect(mockRegister).toHaveBeenCalledWith('new@example.com', 'password123', 'New User');
      expect(mockNavigate).toHaveBeenCalledWith('/');
    });
  });

  it('shows the server error message when login fails', async () => {
    mockLogin.mockRejectedValue(new Error('Invalid credentials'));
    const { container } = render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    );

    fireEvent.change(container.querySelector('input[type="email"]') as Element, {
      target: { value: 'a@b.c' },
    });
    fireEvent.change(container.querySelector('input[type="password"]') as Element, {
      target: { value: 'x' },
    });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    await waitFor(() => expect(screen.getByText('Invalid credentials')).toBeInTheDocument());
  });

  it('falls back to the generic message for non-Error rejections', async () => {
    mockLogin.mockRejectedValue('opaque failure');
    const { container } = render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    );

    fireEvent.change(container.querySelector('input[type="email"]') as Element, {
      target: { value: 'a@b.c' },
    });
    fireEvent.change(container.querySelector('input[type="password"]') as Element, {
      target: { value: 'x' },
    });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    await waitFor(() => expect(screen.getByText('auth.loginFailed')).toBeInTheDocument());
  });

  it('verifies the MFA code and navigates on success', async () => {
    mockLogin.mockResolvedValue({ mfaRequired: true, userId: 'user-1' });
    mockVerifyMfa.mockResolvedValue({});
    const { container } = render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    );

    fireEvent.change(container.querySelector('input[type="email"]') as Element, {
      target: { value: 'a@b.c' },
    });
    fireEvent.change(container.querySelector('input[type="password"]') as Element, {
      target: { value: 'x' },
    });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));
    await waitFor(() => expect(screen.getByText(/auth\.mfaRequired/i)).toBeInTheDocument());

    const mfaInput = container.querySelector('#mfaCode') as HTMLInputElement;
    const verifyButton = screen.getByRole('button', { name: /auth\.verify/i }) as HTMLButtonElement;
    expect(verifyButton.disabled).toBe(true);
    fireEvent.change(mfaInput, { target: { value: '1a2b3c' } });
    expect(mfaInput.value).toBe('123');
    fireEvent.change(mfaInput, { target: { value: '123456' } });
    expect(verifyButton.disabled).toBe(false);

    fireEvent.click(verifyButton);
    await waitFor(() => {
      expect(mockVerifyMfa).toHaveBeenCalledWith('123456');
      expect(mockNavigate).toHaveBeenCalledWith('/');
    });
  });

  it('shows the verify error and supports going back to the login form', async () => {
    mockLogin.mockResolvedValue({ mfaRequired: true, userId: 'user-1' });
    mockVerifyMfa.mockRejectedValue(new Error('Invalid TOTP code'));
    const { container } = render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    );

    fireEvent.change(container.querySelector('input[type="email"]') as Element, {
      target: { value: 'a@b.c' },
    });
    fireEvent.change(container.querySelector('input[type="password"]') as Element, {
      target: { value: 'x' },
    });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));
    await waitFor(() => expect(screen.getByText(/auth\.mfaRequired/i)).toBeInTheDocument());

    fireEvent.change(container.querySelector('#mfaCode') as Element, {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: /auth\.verify/i }));
    await waitFor(() => expect(screen.getByText('Invalid TOTP code')).toBeInTheDocument());

    fireEvent.click(screen.getByText('common.back'));
    expect(container.querySelector('input[type="email"]')).toBeInTheDocument();
  });
});
