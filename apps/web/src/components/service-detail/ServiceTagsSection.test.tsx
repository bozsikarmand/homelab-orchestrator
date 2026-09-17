import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ServiceTagsSection } from './ServiceTagsSection';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
}));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ServiceTagsSection serviceId="svc-1" />
    </QueryClientProvider>
  );
}

describe('ServiceTagsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockResolvedValue({ service: { tags: ['web', 'prod'] } });
    apiMock.patch.mockResolvedValue({});
  });

  it('renders the existing tags and the add control stays empty-disabled', async () => {
    renderSection();
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/services/svc-1'));
    expect(await screen.findByText('web')).toBeInTheDocument();
    expect(screen.getByText('prod')).toBeInTheDocument();
    expect((screen.getByRole('button', { name: 'common.add' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });

  it('adds a tag (lowercased, deduped) and clears the input', async () => {
    renderSection();
    await screen.findByText('web');

    fireEvent.change(screen.getByPlaceholderText('services.tagPlaceholder'), {
      target: { value: '  Critical ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.add' }));

    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/services/svc-1/tags', {
        tags: ['web', 'prod', 'critical'],
      });
      expect(toastMock.success).toHaveBeenCalledWith('services.tagsSaved');
    });
  });

  it('ignores duplicate tags', async () => {
    renderSection();
    await screen.findByText('web');

    fireEvent.change(screen.getByPlaceholderText('services.tagPlaceholder'), {
      target: { value: 'web' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.add' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(apiMock.patch).not.toHaveBeenCalled();
  });

  it('removes a tag via the × button', async () => {
    renderSection();
    await screen.findByText('web');

    fireEvent.click(screen.getByText('web').parentElement!.querySelector('button')!);
    await waitFor(() =>
      expect(apiMock.patch).toHaveBeenCalledWith('/services/svc-1/tags', { tags: ['prod'] })
    );
  });

  it('surfaces save errors', async () => {
    apiMock.patch.mockRejectedValue(new Error('validation failed'));
    renderSection();
    await screen.findByText('web');

    fireEvent.click(screen.getByText('web').parentElement!.querySelector('button')!);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('validation failed'));
  });
});
