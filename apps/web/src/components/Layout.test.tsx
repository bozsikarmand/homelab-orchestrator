import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Layout from './Layout';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      opts?.count !== undefined ? `${key}:${opts.count}` : key,
  }),
}));

const authMock = vi.hoisted(() => ({
  user: { id: 'u1', name: 'Admin', email: 'a@b.co', isPlatformAdmin: true, mfaEnrolled: true },
  currentOrg: {
    id: 'org-a',
    name: 'Acme',
    slug: 'acme',
    plan: 'PRO',
    role: 'OWNER',
    requireMfa: false,
  },
  orgs: [
    { id: 'org-a', name: 'Acme', slug: 'acme', plan: 'PRO', role: 'OWNER', requireMfa: false },
    { id: 'org-b', name: 'Beta', slug: 'beta', plan: 'FREE', role: 'ADMIN', requireMfa: false },
  ],
  logout: vi.fn(),
  switchOrg: vi.fn(),
}));
vi.mock('../lib/auth', () => ({ useAuth: () => authMock }));

const themeMock = vi.hoisted(() => ({ resolved: 'light', setTheme: vi.fn() }));
vi.mock('../lib/theme', () => ({ useTheme: () => themeMock }));

const apiMock = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../lib/api', () => ({ api: apiMock }));

function renderLayout(path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="*" element={<div>outlet-content</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Layout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.currentOrg = authMock.orgs[0];
    authMock.user = {
      id: 'u1',
      name: 'Admin',
      email: 'a@b.co',
      isPlatformAdmin: true,
      mfaEnrolled: true,
    };
    themeMock.resolved = 'light';
    apiMock.get.mockResolvedValue({ alerts: [] });
  });

  it('renders the navigation with the active route highlighted', () => {
    renderLayout('/servers');
    expect(screen.getByText('nav.dashboard')).toBeInTheDocument();
    expect(screen.getByText('nav.servers')).toBeInTheDocument();
    expect(screen.getByText('outlet-content')).toBeInTheDocument();

    const serversLink = screen.getByText('nav.servers').closest('a')!;
    const dashboardLink = screen.getByText('nav.dashboard').closest('a')!;
    const activeClass = /(^|\s)bg-zinc-100(\s|$)/;
    // active: zinc wash + accent left bar (see the ui-design skill)
    expect(serversLink.className).toMatch(activeClass);
    expect(serversLink.querySelector('span.bg-accent-500')).not.toBeNull();
    expect(dashboardLink.className).not.toMatch(activeClass);
    expect(dashboardLink.querySelector('span.bg-accent-500')).toBeNull();
  });

  it('switches organisations from the dropdown', async () => {
    renderLayout();
    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(screen.getByText('PRO')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Acme'));
    const beta = await screen.findByText('Beta');
    fireEvent.click(beta);

    expect(authMock.switchOrg).toHaveBeenCalledWith('org-b');
    // menu closed after switching
    expect(screen.queryByText('Beta')).not.toBeInTheDocument();
  });

  it('requests the opposite theme from the footer', () => {
    renderLayout();
    fireEvent.click(screen.getByText('settings.themeDark'));
    expect(themeMock.setTheme).toHaveBeenCalledWith('dark');
  });

  it('shows the user and logs out on demand', () => {
    renderLayout();
    expect(screen.getByText('Admin')).toBeInTheDocument();
    expect(screen.getByText('a@b.co')).toBeInTheDocument();

    fireEvent.click(screen.getByTitle('auth.logout'));
    expect(authMock.logout).toHaveBeenCalled();
  });

  it('banners MFA enrolment when the org enforces it', () => {
    authMock.user = { ...authMock.user, mfaEnrolled: false };
    authMock.currentOrg = { ...authMock.currentOrg, requireMfa: true };
    const { container } = renderLayout();
    expect(screen.getByText('security.orgMfaRequiredBanner')).toBeInTheDocument();
    expect(container.querySelector('a[href="/settings/security"]')).toBeInTheDocument();
  });

  it('hides the MFA banner once enrolled', () => {
    authMock.currentOrg = { ...authMock.currentOrg, requireMfa: true };
    renderLayout();
    expect(screen.queryByText('security.orgMfaRequiredBanner')).not.toBeInTheDocument();
  });

  it.each([
    [0, null],
    [3, '3'],
    [12, '9+'],
  ])('shows the firing-alerts badge for %i alerts', async (count, badge) => {
    apiMock.get.mockResolvedValue({
      alerts: Array.from({ length: count }, (_, i) => ({ id: String(i) })),
    });
    renderLayout();
    await waitFor(() => expect(apiMock.get).toHaveBeenCalled());
    if (badge) {
      expect(await screen.findByText(badge)).toBeInTheDocument();
    } else {
      expect(screen.queryByText('9+')).not.toBeInTheDocument();
    }
  });
});
