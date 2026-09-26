import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';

interface TerminalProps {
  serviceId: string;
  command?: string;
  onClose?: () => void;
}

export function Terminal({ serviceId, command, onClose }: TerminalProps) {
  const { t } = useTranslation();
  const termRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected' | 'error'>(
    'connecting'
  );
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!termRef.current) return;

    // Create terminal
    const xterm = new XTerm({
      cursorBlink: true,
      fontSize: 14,
      fontFamily: '"JetBrains Mono", "Fira Code", "Cascadia Code", monospace',
      theme: {
        background: '#0f172a',
        foreground: '#e2e8f0',
        cursor: '#3b82f6',
        selectionBackground: '#334155',
        black: '#0f172a',
        red: '#ef4444',
        green: '#22c55e',
        yellow: '#eab308',
        blue: '#3b82f6',
        magenta: '#a855f7',
        cyan: '#06b6d4',
        white: '#e2e8f0',
      },
    });

    const fitAddon = new FitAddon();
    const webLinksAddon = new WebLinksAddon();
    xterm.loadAddon(fitAddon);
    xterm.loadAddon(webLinksAddon);

    xterm.open(termRef.current);
    fitAddon.fit();

    xtermRef.current = xterm;
    fitAddonRef.current = fitAddon;

    xterm.writeln('\x1b[34m● Connecting to service...\x1b[0m');

    // Connect WebSocket
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    // Cookie auth — no token in URL needed
    const params = new URLSearchParams({ serviceId });
    if (command) params.set('command', command);
    const wsUrl = `${protocol}//${window.location.host}/ws/terminal?${params}`;

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      xterm.writeln('\x1b[34m● WebSocket connected, waiting for SSH...\x1b[0m');
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        switch (msg.type) {
          case 'connected':
            setStatus('connected');
            xterm.writeln('\x1b[32m● Connected!\x1b[0m\r\n');
            break;
          case 'data':
            xterm.write(Uint8Array.from(atob(msg.data), (c) => c.charCodeAt(0)));
            break;
          case 'error':
            setStatus('error');
            setErrorMsg(msg.message);
            xterm.writeln(`\r\n\x1b[31m● Error: ${msg.message}\x1b[0m`);
            break;
          case 'disconnected':
            setStatus('disconnected');
            xterm.writeln('\r\n\x1b[33m● Session ended.\x1b[0m');
            break;
        }
      } catch {
        // Non-JSON message
      }
    };

    ws.onerror = () => {
      setStatus('error');
      setErrorMsg(t('terminal.connectionFailed'));
      xterm.writeln('\r\n\x1b[31m● WebSocket error\x1b[0m');
    };

    ws.onclose = () => {
      if (status === 'connecting') {
        setStatus('error');
        setErrorMsg(t('terminal.connectionClosed'));
      }
      xterm.writeln('\r\n\x1b[33m● Disconnected. Press any key to close.\x1b[0m');
    };

    // Terminal input → WebSocket
    xterm.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'input',
            data: btoa(data),
          })
        );
      }
    });

    // Handle resize
    const handleResize = () => {
      fitAddon.fit();
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'resize',
            cols: xterm.cols,
            rows: xterm.rows,
          })
        );
      }
    };

    xterm.onResize(({ cols, rows }) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }));
      }
    });

    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(termRef.current);

    return () => {
      resizeObserver.disconnect();
      ws.close();
      xterm.dispose();
      xtermRef.current = null;
      wsRef.current = null;
    };
  }, [serviceId]);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 py-2 bg-zinc-900 border-b border-zinc-700">
        <div className="flex items-center gap-2">
          <div
            className={`w-2 h-2 rounded-full ${
              status === 'connected'
                ? 'bg-green-500'
                : status === 'connecting'
                  ? 'bg-yellow-500 animate-pulse'
                  : status === 'error'
                    ? 'bg-red-500'
                    : 'bg-zinc-500'
            }`}
          />
          <span className="text-sm text-zinc-300">
            {status === 'connected'
              ? t('terminal.connected')
              : status === 'connecting'
                ? t('terminal.connecting')
                : status === 'error'
                  ? t('terminal.error', { message: errorMsg })
                  : t('terminal.disconnected')}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => xtermRef.current?.clear()}
            className="text-zinc-400 hover:text-white text-sm"
          >
            {t('common.clear')}
          </button>
          {onClose && (
            <button onClick={onClose} className="text-zinc-400 hover:text-white text-sm">
              {t('jobs.close')}
            </button>
          )}
        </div>
      </div>
      <div ref={termRef} className="flex-1 bg-[#0f172a] p-1" />
    </div>
  );
}
