import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NotificationChannels } from './NotificationChannels';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
}));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

function renderComponent() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NotificationChannels />
    </QueryClientProvider>
  );
}

const SETTINGS = {
  configured: true,
  discordWebhookUrl: '***configured***',
  slackWebhookUrl: '',
  telegramBotToken: '***configured***',
  telegramChatId: '42',
  ntfyUrl: 'https://ntfy.example',
  ntfyTopic: 'alerts',
  ntfyToken: '',
};

describe('NotificationChannels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockImplementation((endpoint: string) => {
      if (endpoint === '/settings/notifications') return Promise.resolve(SETTINGS);
      if (endpoint === '/settings/notifications/webhooks')
        return Promise.resolve({
          webhooks: [{ url: 'https://hooks.example/x', secret: '***configured***' }],
        });
      return Promise.reject(new Error(`unexpected ${endpoint}`));
    });
    apiMock.put.mockResolvedValue({});
    apiMock.post.mockResolvedValue({});
  });

  it('populates the form from the stored settings', async () => {
    renderComponent();

    // wait until the query-driven form actually populates
    await waitFor(() => expect(screen.getByDisplayValue('42')).toBeInTheDocument());
    // channel fields keep the masked sentinel verbatim (sent on save so the
    // backend preserves the stored secret)
    expect(screen.getByPlaceholderText('https://discord.com/api/webhooks/…')).toHaveValue(
      '***configured***'
    );
    expect(screen.getByDisplayValue('alerts')).toBeInTheDocument();
    // webhook secrets, unlike channel fields, are blanked in the form
    expect(screen.getByDisplayValue('https://hooks.example/x')).toBeInTheDocument();
  });

  it('saves both the channel settings and the webhook list', async () => {
    renderComponent();
    await waitFor(() => expect(screen.getByDisplayValue('42')).toBeInTheDocument());

    // change a visible field
    fireEvent.change(screen.getByDisplayValue('alerts'), { target: { value: 'alerts-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(apiMock.put).toHaveBeenCalledTimes(2));
    const [channelsEndpoint, channelsBody] = apiMock.put.mock.calls[0];
    expect(channelsEndpoint).toBe('/settings/notifications');
    expect(channelsBody.ntfyTopic).toBe('alerts-2');
    // masked secret fields round-trip unchanged
    expect(channelsBody.discordWebhookUrl).toBe('***configured***');

    const [webhooksEndpoint, webhooksBody] = apiMock.put.mock.calls[1];
    expect(webhooksEndpoint).toBe('/settings/notifications/webhooks');
    expect(webhooksBody.webhooks).toEqual([{ url: 'https://hooks.example/x', secret: '' }]);

    expect(toastMock.success).toHaveBeenCalledWith('monitoring.notifications.saved');
  });

  it('adds and removes custom webhook rows', async () => {
    renderComponent();
    await waitFor(() =>
      expect(screen.getByDisplayValue('https://hooks.example/x')).toBeInTheDocument()
    );

    fireEvent.click(screen.getByRole('button', { name: /Add webhook/ }));
    const rows = screen.getAllByPlaceholderText('https://example.com/webhook');
    expect(rows).toHaveLength(2);

    // remove the first row
    const removeButtons = screen.getAllByRole('button', { name: 'common.delete' });
    fireEvent.click(removeButtons[0]);
    await waitFor(() =>
      expect(screen.getAllByPlaceholderText('https://example.com/webhook')).toHaveLength(1)
    );
  });

  it('sends a test notification per channel and surfaces failures', async () => {
    renderComponent();
    // wait for the form to populate before reading the button states
    await waitFor(() => expect(screen.getByDisplayValue('42')).toBeInTheDocument());
    const testButtons = screen.getAllByTitle('monitoring.notifications.test');

    // discord is configured, slack is not
    expect(testButtons[0]).toBeEnabled();
    expect(testButtons[1]).toBeDisabled();

    fireEvent.click(testButtons[0]);
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/settings/notifications/test', {
        channel: 'discord',
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('monitoring.notifications.testSent');

    apiMock.post.mockRejectedValueOnce(new Error('webhook down'));
    fireEvent.click(testButtons[0]);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('webhook down'));
  });

  it('surfaces save failures', async () => {
    apiMock.put.mockRejectedValue(new Error('settings ro'));
    renderComponent();
    await waitFor(() => expect(screen.getByDisplayValue('42')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('settings ro'));
  });

  it('edits webhook row urls and secrets before saving', async () => {
    renderComponent();
    await waitFor(() =>
      expect(screen.getByDisplayValue('https://hooks.example/x')).toBeInTheDocument()
    );

    fireEvent.change(screen.getByDisplayValue('https://hooks.example/x'), {
      target: { value: 'https://hooks.example/y' },
    });
    fireEvent.change(screen.getByPlaceholderText('HMAC secret (optional)'), {
      target: { value: 'hmac-1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => {
      const [, webhooksBody] = apiMock.put.mock.calls.find(
        ([endpoint]) => endpoint === '/settings/notifications/webhooks'
      )!;
      expect(webhooksBody.webhooks).toEqual([{ url: 'https://hooks.example/y', secret: 'hmac-1' }]);
    });
  });
});
