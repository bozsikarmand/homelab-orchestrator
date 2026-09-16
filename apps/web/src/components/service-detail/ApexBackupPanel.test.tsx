import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApexBackupPanel } from './ApexBackupPanel';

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

const BACKUP = {
  id: 'bkp-1',
  type: 'ORACLE_EXPDB',
  status: 'COMPLETED',
  createdAt: '2026-09-15T03:00:00Z',
  sizeBytes: '2048',
  storagePath: 'restic:snap-1',
};

function renderPanel(backups: unknown[] = [BACKUP]) {
  apiMock.get.mockResolvedValue({ backups });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ApexBackupPanel serviceId="svc-apex" />
    </QueryClientProvider>
  );
}

describe('ApexBackupPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.post.mockResolvedValue({});
  });

  it('lists the recent backups', async () => {
    renderPanel();
    expect(await screen.findByText('ORACLE_EXPDB')).toBeInTheDocument();
    expect(screen.getByText(/COMPLETED/)).toBeInTheDocument();
    // restore offered for completed backups
    expect(screen.getByRole('button', { name: 'apex.backup.restore' })).toBeInTheDocument();
  });

  it('shows the empty state without backups', async () => {
    renderPanel([]);
    expect(await screen.findByText('apex.backup.noBackups')).toBeInTheDocument();
  });

  it('starts a backup with the selected method and APEX-export flag', async () => {
    renderPanel();
    await screen.findByText('ORACLE_EXPDB');

    // defaults: expdp + include APEX export
    fireEvent.click(screen.getByRole('button', { name: 'apex.backup.startBackup' }));
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/backups', {
        type: 'ORACLE_EXPDB',
        config: { serviceId: 'svc-apex', method: 'expdp', includeApexExport: true },
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('apex.backup.started');

    // switch to rman, disable the export, rerun
    fireEvent.change(screen.getByDisplayValue('Data Pump (expdp)'), {
      target: { value: 'rman' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'apex.backup.startBackup' }));
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenLastCalledWith('/backups', {
        type: 'ORACLE_EXPDB',
        config: { serviceId: 'svc-apex', method: 'rman', includeApexExport: false },
      })
    );
  });

  it('warns about ARCHIVELOG when RMAN is selected', async () => {
    renderPanel();
    await screen.findByText('ORACLE_EXPDB');
    expect(screen.queryByText('apex.backup.rmanWarning')).not.toBeInTheDocument();

    fireEvent.change(screen.getByDisplayValue('Data Pump (expdp)'), {
      target: { value: 'rman' },
    });
    expect(screen.getByText('apex.backup.rmanWarning')).toBeInTheDocument();
  });

  it('runs the restore drill only after confirmation', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPanel();
    await screen.findByText('ORACLE_EXPDB');

    fireEvent.click(screen.getByRole('button', { name: 'apex.backup.drill' }));
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-apex/apex/backup/drill', {})
    );
    expect(toastMock.success).toHaveBeenCalledWith('apex.backup.drillStarted');
    confirmSpy.mockRestore();

    const cancelSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'apex.backup.drill' }));
    expect(apiMock.post).toHaveBeenCalledTimes(1);
    cancelSpy.mockRestore();
  });

  it('restores a completed backup with confirmation guards', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPanel();
    await screen.findByText('ORACLE_EXPDB');

    fireEvent.click(screen.getByRole('button', { name: 'apex.backup.restore' }));
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/backups/bkp-1/restore', {
        confirmServiceId: 'svc-apex',
        overwrite: true,
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('apex.backup.restoreStarted');
    confirmSpy.mockRestore();

    const cancelSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'apex.backup.restore' }));
    expect(apiMock.post).toHaveBeenCalledTimes(1);
    cancelSpy.mockRestore();
  });
});
