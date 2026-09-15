import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { useJobLogs } from './useJobLogs';
import { api } from '../lib/api';

vi.mock('../lib/api', () => ({
  api: {
    get: vi.fn(),
  },
}));

const ORG = 'org-1';

vi.mock('../lib/auth', () => ({
  useAuth: () => ({ currentOrg: { id: ORG } }),
}));

const fetchMock = vi.fn();

/** Build an SSE response whose body streams the given string chunks. */
function sseResponse(chunks: string[], ok = true, status = 200): Response {
  const encoder = new TextEncoder();
  let index = 0;
  return {
    ok,
    status,
    body: {
      getReader: () => ({
        read: () => {
          if (index >= chunks.length) return Promise.resolve({ done: true, value: undefined });
          const value = encoder.encode(chunks[index++]);
          return Promise.resolve({ done: false, value });
        },
      }),
    },
  } as unknown as Response;
}

describe('useJobLogs', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    // default: empty REST log list so the SSE-end fallback never crashes
    (api.get as ReturnType<typeof vi.fn>).mockReset();
    (api.get as ReturnType<typeof vi.fn>).mockResolvedValue({ logs: [] });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('stays idle without a jobId or org context', () => {
    const { result } = renderHook(() => useJobLogs(null));
    expect(result.current.logs).toEqual([]);
    expect(result.current.isConnected).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('streams connected/log/status/complete events from the SSE feed', async () => {
    fetchMock.mockResolvedValue(
      sseResponse([
        'event: connected\ndata: {"jobId":"job-1"}\n\n',
        // two events in a single chunk
        'event: log\ndata: {"id":"l1","level":"INFO","message":"step 1"}\n\n' +
          'event: status\ndata: {"status":"RUNNING","progress":40}\n\n',
        // event data split across chunk boundaries
        'event: complete\nda',
        'ta: {"status":"COMPLETED"}\n\n',
      ])
    );

    const { result } = renderHook(() => useJobLogs('job-1'));

    await waitFor(() => expect(result.current.isComplete).toBe(true));

    expect(result.current.isConnected).toBe(true);
    expect(result.current.logs).toEqual([{ id: 'l1', level: 'INFO', message: 'step 1' }]);
    expect(result.current.status).toBe('COMPLETED');
    expect(result.current.progress).toBe(40);
    expect(result.current.error).toBeNull();

    // SSE succeeded and produced logs — the REST fallback must not clobber them
    expect(api.get).toHaveBeenCalledWith(`/jobs/${ORG}/job-1/logs`);
  });

  it('surfaces the error and completes when the stream reports failure', async () => {
    fetchMock.mockResolvedValue(
      sseResponse(['event: complete\ndata: {"status":"FAILED","error":"boom"}\n\n'])
    );

    const { result } = renderHook(() => useJobLogs('job-9'));

    await waitFor(() => expect(result.current.isComplete).toBe(true));
    expect(result.current.error).toBe('boom');
    expect(result.current.status).toBe('FAILED');
  });

  it('falls back to the REST log endpoint when SSE never delivers', async () => {
    fetchMock.mockResolvedValue(sseResponse([])); // stream ends immediately, no events
    (api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      logs: [{ id: 'r1', level: 'WARN', message: 'from rest' }],
    });

    const { result } = renderHook(() => useJobLogs('job-2'));

    await waitFor(() => expect(result.current.isComplete).toBe(true));
    expect(result.current.logs).toEqual([{ id: 'r1', level: 'WARN', message: 'from rest' }]);
    expect(result.current.progress).toBe(100);
  });

  it('falls back to REST and records the error on network failure', async () => {
    const netError = new Error('connection refused');
    fetchMock.mockRejectedValue(netError);
    (api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      logs: [{ id: 'r2', level: 'INFO', message: 'rest fallback' }],
    });

    const { result } = renderHook(() => useJobLogs('job-3'));

    await waitFor(() => expect(result.current.isComplete).toBe(true));
    expect(result.current.error).toBe('connection refused');
    expect(result.current.logs).toHaveLength(1);
  });

  it('aborts the stream on unmount without triggering the fallback', async () => {
    let capturedSignal: AbortSignal | undefined;
    fetchMock.mockImplementation((_url: string, opts: RequestInit) => {
      capturedSignal = opts.signal as AbortSignal;
      // a stream that never ends on its own, so the abort lands mid-read
      return Promise.resolve({
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: () => {
              if (capturedSignal?.aborted) {
                return Promise.reject(new DOMException('aborted', 'AbortError'));
              }
              return new Promise(() => {
                /* stays pending until abort */
              });
            },
            cancel: () => {},
          }),
        },
      } as unknown as Response);
    });

    const { unmount } = renderHook(() => useJobLogs('job-4'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    act(() => unmount());
    expect(capturedSignal?.aborted).toBe(true);
    expect(api.get).not.toHaveBeenCalled();
  });

  it('ignores malformed SSE payloads', async () => {
    fetchMock.mockResolvedValue(
      sseResponse(['event: log\ndata: {not json}\n\n', 'garbage line\n\n'])
    );

    const { result } = renderHook(() => useJobLogs('job-5'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // give the stream a tick to process
    await waitFor(() => expect(result.current.logs).toEqual([]));
    expect(result.current.error).toBeNull();
  });
});
