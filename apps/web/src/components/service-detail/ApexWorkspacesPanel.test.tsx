import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApexWorkspacesPanel } from './ApexWorkspacesPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), del: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

const WORKSPACES = [
  { name: 'CENTRAL', id: 123456 },
  { name: 'DEV APP', id: 123457 },
];

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ApexWorkspacesPanel serviceId="svc-apex" />
    </QueryClientProvider>
  );
}

describe('ApexWorkspacesPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockResolvedValue({ workspaces: WORKSPACES });
    apiMock.post.mockResolvedValue({});
    apiMock.del.mockResolvedValue({});
  });

  it('lists the APEX workspaces with their ids', async () => {
    renderPanel();
    expect(await screen.findByText('CENTRAL')).toBeInTheDocument();
    expect(screen.getByText('ID: 123456')).toBeInTheDocument();
    expect(screen.getByText('DEV APP')).toBeInTheDocument();
  });

  it('creates a workspace with trimmed fields, dropping empty optionals', async () => {
    renderPanel();
    await screen.findByText('CENTRAL');

    fireEvent.change(screen.getByPlaceholderText('e.g. MYAPP'), {
      target: { value: '  MYAPP  ' },
    });
    fireEvent.change(screen.getByPlaceholderText('dev@localhost'), {
      target: { value: ' dev@example.com ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'apex.workspaces.create' }));

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-apex/apex/workspaces', {
        workspaceName: 'MYAPP',
        devUsername: undefined,
        devPassword: undefined,
        devEmail: 'dev@example.com',
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('apex.workspaces.createStarted');
    // form reset
    expect(screen.getByPlaceholderText('e.g. MYAPP')).toHaveValue('');
  });

  it('keeps create disabled until a name is entered', async () => {
    renderPanel();
    await screen.findByText('CENTRAL');

    const create = screen.getByRole('button', { name: 'apex.workspaces.create' });
    expect(create).toBeDisabled();
    expect(apiMock.post).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('e.g. MYAPP'), {
      target: { value: 'X' },
    });
    expect(create).toBeEnabled();
  });

  it('deletes with confirmation and URL-encodes the workspace name', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPanel();
    await screen.findByText('DEV APP');

    // delete buttons carry only an icon — reach them through their list item
    const items = screen.getAllByRole('listitem');
    fireEvent.click(items[1].querySelector('button')!);

    await waitFor(() =>
      expect(apiMock.del).toHaveBeenCalledWith('/services/svc-apex/apex/workspaces/DEV%20APP')
    );
    expect(toastMock.success).toHaveBeenCalledWith('apex.workspaces.deleteStarted');
    confirmSpy.mockRestore();
  });

  it('does not delete when the confirmation is cancelled', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderPanel();
    await screen.findByText('CENTRAL');

    fireEvent.click(screen.getAllByRole('listitem')[0].querySelector('button')!);
    expect(apiMock.del).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('surfaces deletion errors via toast', async () => {
    apiMock.del.mockRejectedValue(new Error('workspace is not empty'));
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPanel();
    await screen.findByText('CENTRAL');

    fireEvent.click(screen.getAllByRole('listitem')[0].querySelector('button')!);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('workspace is not empty'));
    confirmSpy.mockRestore();
  });
});
