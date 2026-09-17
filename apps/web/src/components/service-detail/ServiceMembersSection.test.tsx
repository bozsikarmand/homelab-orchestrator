import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ServiceMembersSection } from './ServiceMembersSection';

const apiMock = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), delete: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

function primeApi(members: unknown[], orgMembers: unknown[]) {
  apiMock.get.mockImplementation((endpoint: string) => {
    if (endpoint === '/services/svc-1/members') return Promise.resolve({ members });
    if (endpoint === '/orgs/org-1/members') return Promise.resolve({ members: orgMembers });
    return Promise.reject(new Error(`unexpected GET ${endpoint}`));
  });
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ServiceMembersSection serviceId="svc-1" orgId="org-1" />
    </QueryClientProvider>
  );
}

const MEMBER = {
  id: 'm1',
  userId: 'u-1',
  role: 'ADMIN',
  user: { id: 'u-1', name: 'Alice', email: 'a@x.io' },
};

describe('ServiceMembersSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.put.mockResolvedValue({});
    apiMock.delete.mockResolvedValue({});
    primeApi([MEMBER], [MEMBER, { user: { id: 'u-2', name: '', email: 'bob@x.io' } }]);
  });

  it('lists members with role badges and excludes them from the add list', async () => {
    renderSection();
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/services/svc-1/members'));

    expect(await screen.findByText('Alice')).toBeInTheDocument();
    // ADMIN appears both as the member role badge and in the role select
    expect(screen.getAllByText('ADMIN').length).toBeGreaterThanOrEqual(1);
    // eligible = org members minus current members → only bob
    const select = screen.getByDisplayValue('services.selectUser') as HTMLSelectElement;
    expect(select.textContent).toContain('bob@x.io');
    expect(select.textContent).not.toContain('Alice');
  });

  it('adds a member with the chosen role and resets the form', async () => {
    renderSection();
    await screen.findByText('Alice');

    fireEvent.change(screen.getByDisplayValue('services.selectUser'), {
      target: { value: 'u-2' },
    });
    fireEvent.change(screen.getByDisplayValue('VIEWER'), { target: { value: 'MEMBER' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.add' }));

    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/services/svc-1/members', {
        userId: 'u-2',
        role: 'MEMBER',
      });
      expect(toastMock.success).toHaveBeenCalledWith('services.memberAdded');
    });
    // form reset
    expect((screen.getByDisplayValue('services.selectUser') as HTMLSelectElement).value).toBe('');
  });

  it('removes a member', async () => {
    renderSection();
    await screen.findByText('Alice');

    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    await waitFor(() => {
      expect(apiMock.delete).toHaveBeenCalledWith('/services/svc-1/members/u-1');
      expect(toastMock.success).toHaveBeenCalledWith('services.memberRemoved');
    });
  });

  it('shows the no-members state and hides the add row when nobody is eligible', async () => {
    primeApi([], []);
    renderSection();
    expect(await screen.findByText('services.noMembers')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'common.add' })).toBeNull();
  });
});
