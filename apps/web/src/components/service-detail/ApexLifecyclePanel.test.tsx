import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApexLifecyclePanel } from './ApexLifecyclePanel';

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

const VERSIONS = { apex: '24.1.2', ords: '24.2.1', tomcat: '9.0.95', oracle: '23.5' };

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ApexLifecyclePanel serviceId="svc-apex" />
    </QueryClientProvider>
  );
}

async function readyComponentSelect() {
  await screen.findByText('24.1.2');
  const selects = screen.getAllByRole('combobox');
  return selects[0];
}

describe('ApexLifecyclePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockResolvedValue({ versions: VERSIONS });
    apiMock.post.mockResolvedValue({});
  });

  it('shows the installed versions of every stack component', async () => {
    renderPanel();
    await screen.findByText('24.1.2');
    expect(screen.getAllByText('Oracle APEX').length).toBeGreaterThan(0); // card + option
    expect(screen.getByText('24.2.1')).toBeInTheDocument(); // ORDS
    expect(screen.getByText('9.0.95')).toBeInTheDocument(); // Tomcat
    expect(screen.getByText('23.5')).toBeInTheDocument(); // Oracle
  });

  it('keeps the update button disabled until component and version are set', async () => {
    renderPanel();
    await screen.findByText('24.1.2');

    const update = screen.getByRole('button', { name: 'apex.lifecycle.update' });
    expect(update).toBeDisabled();

    const select = await readyComponentSelect();
    fireEvent.change(select, { target: { value: 'ords' } });
    expect(update).toBeDisabled();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: '24.3.0' } });
    expect(update).toBeEnabled();
  });

  it('posts the update with the pre-backup flag (default on, toggleable)', async () => {
    renderPanel();
    const select = await readyComponentSelect();
    fireEvent.change(select, { target: { value: 'ords' } });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '24.3.0' } });

    // default: pre-backup enabled
    fireEvent.click(screen.getByRole('button', { name: 'apex.lifecycle.update' }));
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-apex/apex/update', {
        component: 'ords',
        targetVersion: '24.3.0',
        preBackup: true,
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('apex.lifecycle.updateStarted');
    // form reset
    expect(screen.getByRole('textbox')).toHaveValue('');

    // second round with the checkbox unchecked
    fireEvent.change(select, { target: { value: 'tomcat' } });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '9.0.100' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'apex.lifecycle.update' }));
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenLastCalledWith('/services/svc-apex/apex/update', {
        component: 'tomcat',
        targetVersion: '9.0.100',
        preBackup: false,
      })
    );
  });

  it('surfaces update errors via toast', async () => {
    apiMock.post.mockRejectedValue(new Error('version not found'));
    renderPanel();
    const select = await readyComponentSelect();
    fireEvent.change(select, { target: { value: 'apex' } });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '99.9' } });

    fireEvent.click(screen.getByRole('button', { name: 'apex.lifecycle.update' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('version not found'));
  });
});
