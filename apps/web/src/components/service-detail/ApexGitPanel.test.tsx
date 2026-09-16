import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApexGitPanel } from './ApexGitPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

const STATUS = {
  repoUrl: 'https://github.com/acme/apex-apps.git',
  branch: 'main',
  lastCommit: 'abc1234',
  dirty: true,
};

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ApexGitPanel serviceId="svc-apex" />
    </QueryClientProvider>
  );
}

async function openConfig() {
  await screen.findByText(STATUS.repoUrl);
  fireEvent.click(screen.getByRole('button', { name: 'apex.git.syncOptions' }));
  const appIds = await screen.findByPlaceholderText('100, 101, 103');
  return appIds;
}

describe('ApexGitPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockResolvedValue({ status: STATUS });
    apiMock.post.mockResolvedValue({});
  });

  it('shows the git status with a dirty indicator', async () => {
    renderPanel();
    await screen.findByText(STATUS.repoUrl);
    expect(screen.getByText('main')).toBeInTheDocument();
    expect(screen.getByText('abc1234')).toBeInTheDocument();
    expect(screen.getByText('apex.git.dirtyWarning')).toBeInTheDocument();
  });

  it('shows the no-repo state when git is not configured', async () => {
    apiMock.get.mockResolvedValue({ status: null });
    renderPanel();
    expect(await screen.findByText('apex.git.noRepoConfigured')).toBeInTheDocument();
  });

  it('exports the parsed app-id list with workspace, branch and message', async () => {
    renderPanel();
    const appIds = await openConfig();

    fireEvent.change(appIds, { target: { value: '100, 101 , 103' } });
    fireEvent.change(screen.getByPlaceholderText('apex.git.commitMessagePlaceholder'), {
      target: { value: 'weekly export' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'apex.git.export' }));

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-apex/apex/git/export', {
        workspace: 'CENTRAL',
        appIds: [100, 101, 103],
        branch: 'main',
        message: 'weekly export',
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('apex.git.exportStarted');
  });

  it('refuses to export without at least one valid app id', async () => {
    renderPanel();
    const appIds = await openConfig();

    fireEvent.change(appIds, { target: { value: 'abc, xyz' } });
    fireEvent.click(screen.getByRole('button', { name: 'apex.git.export' }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('apex.git.appIdsRequired'));
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('imports without app ids (full workspace) or with a filtered list', async () => {
    renderPanel();
    const appIds = await openConfig();

    // empty field -> appIds omitted
    fireEvent.click(screen.getByRole('button', { name: 'apex.git.import' }));
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-apex/apex/git/import', {
        workspace: 'CENTRAL',
        appIds: undefined,
        branch: 'main',
      })
    );

    // partial list with junk entries filtered out
    fireEvent.change(appIds, { target: { value: '100, nope, 102' } });
    fireEvent.click(screen.getByRole('button', { name: 'apex.git.import' }));
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenLastCalledWith('/services/svc-apex/apex/git/import', {
        workspace: 'CENTRAL',
        appIds: [100, 102],
        branch: 'main',
      })
    );

    apiMock.post.mockRejectedValueOnce(new Error('merge conflict'));
    fireEvent.click(screen.getByRole('button', { name: 'apex.git.import' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('merge conflict'));
  });
});
