import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ServiceTasksPanel } from './ServiceTasksPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

const TASK = {
  id: 'task-1',
  name: 'nightly backup',
  command: 'restic backup /data',
  cronExpression: '0 3 * * *',
  enabled: true,
  lastRunAt: '2026-09-15T03:00:00Z',
  lastStatus: 'SUCCESS',
};

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ServiceTasksPanel serviceId="svc-1" />
    </QueryClientProvider>
  );
}

describe('ServiceTasksPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockResolvedValue({ tasks: [TASK] });
  });

  it('lists tasks with cron and last-run status', async () => {
    renderPanel();
    expect(await screen.findByText('nightly backup')).toBeInTheDocument();
    expect(screen.getByText('restic backup /data')).toBeInTheDocument();
    expect(screen.getByText('0 3 * * *')).toBeInTheDocument();
    expect(screen.getByText('(SUCCESS)')).toHaveClass('text-green-600');
  });

  it('shows the empty state when there are no tasks', async () => {
    apiMock.get.mockResolvedValue({ tasks: [] });
    renderPanel();
    expect(await screen.findByText('serviceTasks.noTasks')).toBeInTheDocument();
  });

  it('creates a task from the form', async () => {
    apiMock.post.mockResolvedValue({});
    renderPanel();
    await screen.findByText('nightly backup');

    fireEvent.click(screen.getByRole('button', { name: /serviceTasks.new/ }));
    fireEvent.change(screen.getByPlaceholderText('serviceTasks.namePlaceholder'), {
      target: { value: 'vacuum' },
    });
    fireEvent.change(screen.getByPlaceholderText('serviceTasks.commandPlaceholder'), {
      target: { value: 'pg_vacuum' },
    });
    fireEvent.change(screen.getByDisplayValue('0 3 * * *'), {
      target: { value: '30 4 * * 0' },
    });

    const save = screen.getByRole('button', { name: 'common.save' });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/tasks', {
        name: 'vacuum',
        command: 'pg_vacuum',
        cronExpression: '30 4 * * 0',
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('serviceTasks.created');
    // form collapsed again
    expect(screen.queryByPlaceholderText('serviceTasks.namePlaceholder')).not.toBeInTheDocument();
  });

  it('keeps the save button disabled until name and command are filled', async () => {
    renderPanel();
    await screen.findByText('nightly backup');
    fireEvent.click(screen.getByRole('button', { name: /serviceTasks.new/ }));

    const save = screen.getByRole('button', { name: 'common.save' });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText('serviceTasks.namePlaceholder'), {
      target: { value: 'x' },
    });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText('serviceTasks.commandPlaceholder'), {
      target: { value: 'y' },
    });
    expect(save).toBeEnabled();
  });

  it('runs a task on demand', async () => {
    apiMock.post.mockResolvedValue({});
    renderPanel();
    await screen.findByText('nightly backup');

    fireEvent.click(screen.getByTitle('serviceTasks.runNow'));
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/tasks/task-1/run', {})
    );
    expect(toastMock.success).toHaveBeenCalledWith('serviceTasks.queued');
  });

  it('toggles task enablement', async () => {
    apiMock.patch.mockResolvedValue({});
    renderPanel();
    await screen.findByText('nightly backup');

    const toggle = screen.getByRole('button', { name: '' });
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(apiMock.patch).toHaveBeenCalledWith('/services/svc-1/tasks/task-1', {
        enabled: false,
      })
    );
  });

  it('deletes only after confirmation and surfaces failures', async () => {
    apiMock.delete.mockResolvedValue({});
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPanel();
    await screen.findByText('nightly backup');

    fireEvent.click(screen.getByTitle('common.delete'));
    await waitFor(() =>
      expect(apiMock.delete).toHaveBeenCalledWith('/services/svc-1/tasks/task-1')
    );
    confirmSpy.mockRestore();

    // cancellation path: no API call
    const confirmNo = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByTitle('common.delete'));
    expect(apiMock.delete).toHaveBeenCalledTimes(1);
    confirmNo.mockRestore();

    // failure path
    apiMock.delete.mockRejectedValue(new Error('forbidden'));
    const confirmYes = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByTitle('common.delete'));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('forbidden'));
    confirmYes.mockRestore();
  });
});
