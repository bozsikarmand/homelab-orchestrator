import { useState, useEffect, useRef } from 'react';
import { api } from '../lib/api';

interface LogEntry {
  id: string;
  level: string;
  message: string;
  createdAt: string;
}

interface UseJobLogsResult {
  logs: LogEntry[];
  status: string | null;
  progress: number;
  isConnected: boolean;
  isComplete: boolean;
  error: string | null;
}

export function useJobLogs(jobId: string | null): UseJobLogsResult {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [isConnected, setIsConnected] = useState(false);
  const [isComplete, setIsComplete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!jobId) return;

    const controller = new AbortController();
    abortRef.current = controller;

    setLogs([]);
    setStatus(null);
    setProgress(0);
    setIsConnected(false);
    setIsComplete(false);
    setError(null);

    const token = api.getAccessToken();

    fetch(`/api/events/jobs/${jobId}/logs`, {
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          setError(`Failed to connect: ${res.status}`);
          return;
        }

        const reader = res.body?.getReader();
        if (!reader) return;

        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          let eventType = '';
          let eventData = '';

          for (const line of lines) {
            if (line.startsWith('event: ')) {
              eventType = line.slice(7);
            } else if (line.startsWith('data: ')) {
              eventData = line.slice(6);
            } else if (line === '' && eventType && eventData) {
              try {
                const parsed = JSON.parse(eventData);

                switch (eventType) {
                  case 'connected':
                    setIsConnected(true);
                    break;
                  case 'log':
                    setLogs((prev) => [...prev, parsed]);
                    break;
                  case 'status':
                    setStatus(parsed.status);
                    if (parsed.progress !== undefined) setProgress(parsed.progress);
                    break;
                  case 'complete':
                    setStatus(parsed.status);
                    setIsComplete(true);
                    if (parsed.error) setError(parsed.error);
                    break;
                }
              } catch {
                // ignore parse errors
              }
              eventType = '';
              eventData = '';
            }
          }
        }
      })
      .catch((err) => {
        if (err.name !== 'AbortError') {
          setError(err.message);
        }
      });

    return () => {
      controller.abort();
    };
  }, [jobId]);

  return { logs, status, progress, isConnected, isComplete, error };
}
