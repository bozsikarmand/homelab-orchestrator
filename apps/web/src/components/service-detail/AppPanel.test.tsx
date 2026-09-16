import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppPanel } from './AppPanel';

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

const SERVICE = {
  id: 'svc-app',
  name: 'web',
  status: 'RUNNING',
  config: { git_repo_url: 'https://github.com/acme/web.git', git_branch: 'develop' },
  outputs: {
    commit_sha: 'abc123def4567890',
    previous_sha: 'fedcba9876543210',
    app_port_host: 10042,
    previews: [
      {
        pr: '42',
        sha: '9999aaaa',
        hostname: 'pr-42-app.example.com',
        deployedAt: '2026-09-15T10:00:00Z',
        jobId: 'job-42',
      },
    ],
  },
};

function renderPanel(service = SERVICE) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AppPanel service={service as any} />
    </QueryClientProvider>
  );
}

describe('AppPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockResolvedValue({});
    apiMock.post.mockResolvedValue({});
  });

  it('renders repo, current commit and host port', () => {
    renderPanel();
    expect(screen.getByText(/github\.com\/acme\/web\.git \(develop\)/)).toBeInTheDocument();
    expect(screen.getByText('abc123de')).toBeInTheDocument();
    expect(screen.getByText('10042')).toBeInTheDocument();
  });

  it('redeploys on demand', async () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: /app.redeploy/ }));

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-app/app/redeploy', {})
    );
    expect(toastMock.success).toHaveBeenCalledWith('app.redeployStarted');
  });

  it('rolls back only after confirmation, showing the target sha', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPanel();

    const rollback = screen.getByRole('button', { name: /app.rollback/ });
    expect(rollback).toHaveTextContent('fedcba98');

    fireEvent.click(rollback);
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-app/app/rollback', {})
    );
    confirmSpy.mockRestore();

    const cancelSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: /app.rollback/ }));
    expect(apiMock.post).toHaveBeenCalledTimes(1);
    cancelSpy.mockRestore();

    apiMock.post.mockRejectedValueOnce(new Error('no previous deployment'));
    const failSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: /app.rollback/ }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('no previous deployment'));
    failSpy.mockRestore();
  });

  it('shows, copies and regenerates the auto-deploy webhook', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    apiMock.get.mockResolvedValue({ path: '/api/webhooks/git/svc-app?token=secret' });

    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'app.webhookShow' }));

    const url = await screen.findByText(
      'http://localhost:3000/api/webhooks/git/svc-app?token=secret'
    );
    expect(url.tagName).toBe('CODE');

    fireEvent.click(screen.getByTitle('app.webhookCopy'));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        'http://localhost:3000/api/webhooks/git/svc-app?token=secret'
      )
    );
    expect(toastMock.success).toHaveBeenCalledWith('app.webhookCopied');

    apiMock.post.mockResolvedValue({ path: '/api/webhooks/git/svc-app?token=newsecret' });
    fireEvent.click(screen.getByRole('button', { name: 'app.webhookRegenerate' }));
    await screen.findByText('http://localhost:3000/api/webhooks/git/svc-app?token=newsecret');
    expect(toastMock.success).toHaveBeenCalledWith('app.webhookRegenerated');
    vi.unstubAllGlobals();
  });

  it('loads preview logs with level colouring', async () => {
    apiMock.get.mockImplementation((endpoint: string) => {
      if (endpoint.includes('/app/webhook')) return Promise.resolve({ path: '/x' });
      if (endpoint.includes('/jobs/job-42/logs'))
        return Promise.resolve([
          { id: '1', level: 'INFO', message: 'build ok', createdAt: '2026-09-15T10:00:00Z' },
          { id: '2', level: 'ERROR', message: 'tests failed', createdAt: '2026-09-15T10:01:00Z' },
        ]);
      return Promise.reject(new Error(`unexpected ${endpoint}`));
    });
    renderPanel();

    expect(screen.getByText('pr-42-app.example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('app.previewLogs'));

    const errorLevel = await screen.findByText('ERROR:');
    expect(errorLevel).toHaveClass('text-red-600');
    expect(screen.getByText('tests failed')).toBeInTheDocument();

    // log loading failure surfaces a toast
    apiMock.get.mockRejectedValueOnce(new Error('job gone'));
    fireEvent.click(screen.getByTitle('app.previewLogs'));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('job gone'));
  });
});
