import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ResourceEditor } from './ResourceEditor';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

const VM_CONFIG = {
  vmConfig: {
    cores: 4,
    memory: 8192,
    disks: [{ id: 'scsi0', size: 128849018880 }],
    status: 'running',
  },
};

describe('ResourceEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.post.mockResolvedValue(VM_CONFIG);
    apiMock.put.mockResolvedValue({});
  });

  it('syncs the config on mount and shows cpu/memory/disk', async () => {
    render(<ResourceEditor serviceId="svc-1" />);
    expect(screen.getByText('common.loading')).toBeInTheDocument();

    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/sync');
      expect(screen.getByText('4 services.cores')).toBeInTheDocument();
      expect(screen.getByText('8192 MB')).toBeInTheDocument();
      expect(screen.getByText('120 GB')).toBeInTheDocument();
    });
  });

  it('surfaces sync errors via toast', async () => {
    apiMock.post.mockRejectedValue(new Error('ssh failed'));
    render(<ResourceEditor serviceId="svc-1" />);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('ssh failed'));
  });

  it('edits and saves resources, then re-syncs', async () => {
    render(<ResourceEditor serviceId="svc-1" />);
    await waitFor(() => screen.getByText('4 services.cores'));

    fireEvent.click(screen.getByText('services.edit'));
    fireEvent.change(screen.getByDisplayValue('4'), { target: { value: '8' } });
    fireEvent.change(screen.getByDisplayValue('8192'), { target: { value: '16384' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/services/svc-1/resources', {
        cores: 8,
        memory: 16384,
        diskSize: 120,
      });
      expect(toastMock.success).toHaveBeenCalledWith('services.resourcesUpdated');
    });
    // re-sync after save: two sync calls total (mount + post-save)
    await waitFor(() =>
      expect(apiMock.post.mock.calls.filter(([u]) => u === '/services/svc-1/sync').length).toBe(2)
    );
  });

  it('cancels editing without saving', async () => {
    render(<ResourceEditor serviceId="svc-1" />);
    await waitFor(() => screen.getByText('4 services.cores'));

    fireEvent.click(screen.getByText('services.edit'));
    fireEvent.change(screen.getByDisplayValue('4'), { target: { value: '16' } });
    fireEvent.click(screen.getByText('common.cancel'));

    expect(apiMock.put).not.toHaveBeenCalled();
    expect(screen.getByText('4 services.cores')).toBeInTheDocument();
  });
});
