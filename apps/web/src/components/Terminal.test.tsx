import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { Terminal } from './Terminal';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const xtermInstances: any[] = [];

vi.mock('@xterm/xterm', () => ({
  Terminal: vi.fn(function () {
    const instance: any = {
      cols: 120,
      rows: 30,
      written: [] as string[],
      dataHandler: null as ((d: string) => void) | null,
      resizeHandler: null as ((e: { cols: number; rows: number }) => void) | null,
      loadAddon: vi.fn(),
      open: vi.fn(),
      fit: vi.fn(),
      writeln: vi.fn(function (s: string) {
        instance.written.push(s);
      }),
      write: vi.fn(),
      clear: vi.fn(),
      dispose: vi.fn(),
      onData: vi.fn((cb: (d: string) => void) => {
        instance.dataHandler = cb;
      }),
      onResize: vi.fn((cb: (e: { cols: number; rows: number }) => void) => {
        instance.resizeHandler = cb;
      }),
    };
    xtermInstances.push(instance);
    return instance;
  }),
}));

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: vi.fn(function () {
    return { fit: vi.fn() };
  }),
}));

vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: vi.fn(function () {
    return {};
  }),
}));

const wsInstances: any[] = [];

class MockWebSocket {
  static OPEN = 1;
  static instances = wsInstances;
  url: string;
  readyState = 1;
  sent: string[] = [];
  close = vi.fn();
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    wsInstances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  emitMessage(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

vi.stubGlobal('WebSocket', MockWebSocket);

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
);

describe('Terminal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    xtermInstances.length = 0;
    wsInstances.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
  });

  function lastPair() {
    return { xterm: xtermInstances.at(-1), ws: wsInstances.at(-1) };
  }

  it('opens the WebSocket with the service and command parameters', () => {
    render(<Terminal serviceId="svc-1" command="rcon-cli" />);
    const { ws } = lastPair();
    expect(ws.url).toBe('ws://localhost:3000/ws/terminal?serviceId=svc-1&command=rcon-cli');
  });

  it('tracks the session lifecycle messages', () => {
    render(<Terminal serviceId="svc-1" />);
    const { xterm, ws } = lastPair();

    act(() => ws.emitMessage({ type: 'connected' }));
    expect(screen.getByText('terminal.connected')).toBeInTheDocument();
    expect(xterm.written.some((l: string) => l.includes('Connected!'))).toBe(true);

    ws.emitMessage({ type: 'data', data: btoa('hello') });
    expect(xterm.write).toHaveBeenCalledWith(
      Uint8Array.from([104, 101, 108, 108, 111]) // "hello"
    );

    act(() => ws.emitMessage({ type: 'disconnected' }));
    expect(screen.getByText('terminal.disconnected')).toBeInTheDocument();

    act(() => ws.emitMessage({ type: 'error', message: 'Forbidden' }));
    expect(screen.getByText('terminal.error')).toBeInTheDocument();
  });

  it('sends base64-encoded keystrokes while the socket is open', () => {
    render(<Terminal serviceId="svc-1" />);
    const { xterm, ws } = lastPair();

    xterm.dataHandler('ls -la');
    expect(ws.sent).toContain(JSON.stringify({ type: 'input', data: btoa('ls -la') }));

    // nothing is sent on a closed socket
    ws.readyState = 3;
    xterm.dataHandler('x');
    expect(ws.sent).toHaveLength(1);
  });

  it('notifies the server about terminal resizes', () => {
    render(<Terminal serviceId="svc-1" />);
    const { xterm, ws } = lastPair();

    xterm.resizeHandler({ cols: 200, rows: 50 });
    expect(ws.sent).toContain(JSON.stringify({ type: 'resize', cols: 200, rows: 50 }));
  });

  it('clears the screen and calls onClose from the header buttons', () => {
    const onClose = vi.fn();
    render(<Terminal serviceId="svc-1" onClose={onClose} />);
    const { xterm } = lastPair();

    fireEvent.click(screen.getByRole('button', { name: 'common.clear' }));
    expect(xterm.clear).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'jobs.close' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('tears the socket and terminal down on unmount', () => {
    const { unmount } = render(<Terminal serviceId="svc-1" />);
    const { xterm, ws } = lastPair();

    unmount();
    expect(ws.close).toHaveBeenCalled();
    expect(xterm.dispose).toHaveBeenCalled();
  });

  it('reports an error when the socket closes before connecting', () => {
    render(<Terminal serviceId="svc-1" />);
    const { ws } = lastPair();

    act(() => ws.onclose?.());
    expect(screen.getByText('terminal.error')).toBeInTheDocument();
  });
});
