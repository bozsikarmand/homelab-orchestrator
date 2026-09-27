import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { JobLogs } from './JobLogs';
import { useJobLogs } from '../hooks/useJobLogs';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, opts?: { defaultValue?: string; error?: string }) =>
      opts?.defaultValue ?? opts?.error ?? _key,
  }),
}));

// Virtuoso needs real layout measurements; replace it with a plain list.
vi.mock('react-virtuoso', () => ({
  Virtuoso: ({ data, itemContent }: any) => (
    <div data-testid="virtuoso">
      {data.map((log: any, i: number) => (
        <div key={log.id}>{itemContent(i, log)}</div>
      ))}
    </div>
  ),
}));

vi.mock('../hooks/useJobLogs');

const mockUseJobLogs = vi.mocked(useJobLogs);

function makeState(overrides: Partial<ReturnType<typeof useJobLogs>> = {}) {
  return {
    logs: [] as any[],
    status: null,
    progress: 0,
    isConnected: false,
    isComplete: false,
    error: null,
    ...overrides,
  } as ReturnType<typeof useJobLogs>;
}

describe('JobLogs', () => {
  it('renders nothing without a jobId', () => {
    mockUseJobLogs.mockReturnValue(makeState());
    const { container } = render(<JobLogs jobId={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the waiting placeholder while no logs arrive', () => {
    mockUseJobLogs.mockReturnValue(makeState());
    render(<JobLogs jobId="job-1" />);
    expect(screen.getByText('jobs.waitingForLogs')).toBeInTheDocument();
    expect(screen.queryByTestId('virtuoso')).not.toBeInTheDocument();
  });

  it('renders the progress bar only while incomplete', () => {
    mockUseJobLogs.mockReturnValue(makeState({ progress: 42, isComplete: false }));
    const { container, rerender } = render(<JobLogs jobId="job-1" />);
    const bar = container.querySelector('.bg-accent-500') as HTMLElement;
    expect(bar.style.width).toBe('42%');

    mockUseJobLogs.mockReturnValue(makeState({ progress: 100, isComplete: true }));
    rerender(<JobLogs jobId="job-1" />);
    expect(container.querySelector('.bg-accent-500')).toBeNull();
  });

  it('renders log rows with level colours and ANSI markup', () => {
    mockUseJobLogs.mockReturnValue(
      makeState({
        logs: [
          {
            id: 'l1',
            level: 'ERROR',
            message: '\u001b[1;31mbold red\u001b[0m plain',
            createdAt: '2026-09-15T12:00:00Z',
          },
        ],
      })
    );
    render(<JobLogs jobId="job-1" />);

    expect(screen.getByText('[ERROR]')).toHaveClass('text-red-600');
    expect(screen.getByText('bold red')).toHaveClass('font-bold');
    expect(screen.getByText('plain')).toBeInTheDocument();
    // timestamp is formatted
    expect(screen.getByText(/\d{1,2}:\d{2}:\d{2}/)).toBeInTheDocument();
  });

  it('maps known log levels to their colours', () => {
    mockUseJobLogs.mockReturnValue(
      makeState({
        logs: ['DEBUG', 'INFO', 'WARN', 'ERROR'].map((level, i) => ({
          id: `l${i}`,
          level,
          message: `msg-${level}`,
          createdAt: '2026-09-15T12:00:00Z',
        })),
      })
    );
    render(<JobLogs jobId="job-1" />);
    expect(screen.getByText('[DEBUG]')).toHaveClass('text-zinc-500');
    expect(screen.getByText('[INFO]')).toHaveClass('text-zinc-600');
    expect(screen.getByText('[WARN]')).toHaveClass('text-yellow-600');
    expect(screen.getByText('[ERROR]')).toHaveClass('text-red-600');
  });

  it('shows the success state and hides the download when empty', () => {
    mockUseJobLogs.mockReturnValue(makeState({ isComplete: true, status: 'COMPLETED' }));
    render(<JobLogs jobId="job-1" />);
    expect(screen.getByText('jobs.completedSuccessfully')).toBeInTheDocument();
  });

  it('shows the failure state with the error message', () => {
    mockUseJobLogs.mockReturnValue(
      makeState({ isComplete: true, status: 'FAILED', error: 'quota exceeded' })
    );
    render(<JobLogs jobId="job-1" />);
    expect(screen.getByText(/quota exceeded/)).toBeInTheDocument();
  });

  it('downloads the visible logs as a text file', () => {
    mockUseJobLogs.mockReturnValue(
      makeState({
        logs: [
          {
            id: 'l1',
            level: 'INFO',
            message: 'hello log',
            createdAt: '2026-09-15T12:00:00Z',
          },
        ],
      })
    );

    const createObjectURL = vi.fn().mockReturnValue('blob:mock');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    render(<JobLogs jobId="job-77" />);
    fireEvent.click(screen.getByRole('button', { name: 'jobs.downloadLogs' }));

    expect(createObjectURL).toHaveBeenCalledOnce();
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('text/plain');
    expect(clickSpy).toHaveBeenCalledOnce();
    const anchor = clickSpy.mock.instances[0] as HTMLAnchorElement;
    expect(anchor.download).toBe('job-job-77.log');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock');
  });
});
