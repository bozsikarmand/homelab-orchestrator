import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ToastProvider, useToast } from './toast';

function Consumer() {
  const toast = useToast();
  return (
    <div>
      <button onClick={() => toast.success('Deployment complete')}>success</button>
      <button onClick={() => toast.error('Deployment failed')}>error</button>
      <button onClick={() => toast.warning('Disk almost full')}>warning</button>
      <button onClick={() => toast.info('Heads up')}>info</button>
    </div>
  );
}

describe('ToastProvider', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders toasts of every type with their message', () => {
    render(
      <ToastProvider>
        <Consumer />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'success' }));
    fireEvent.click(screen.getByRole('button', { name: 'error' }));
    fireEvent.click(screen.getByRole('button', { name: 'warning' }));
    fireEvent.click(screen.getByRole('button', { name: 'info' }));

    expect(screen.getByText('Deployment complete')).toBeInTheDocument();
    expect(screen.getByText('Deployment failed')).toBeInTheDocument();
    expect(screen.getByText('Disk almost full')).toBeInTheDocument();
    expect(screen.getByText('Heads up')).toBeInTheDocument();

    // type-specific styling is applied
    expect(screen.getByText('Deployment complete').parentElement).toHaveClass('bg-green-50');
    expect(screen.getByText('Deployment failed').parentElement).toHaveClass('bg-red-50');
  });

  it('dismisses a toast via its close button', () => {
    render(
      <ToastProvider>
        <Consumer />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'info' }));
    const toast = screen.getByText('Heads up');
    fireEvent.click(toast.parentElement!.querySelector('button')!);

    expect(screen.queryByText('Heads up')).not.toBeInTheDocument();
  });

  it('auto-dismisses info toasts after 5s and errors after 8s', () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <Consumer />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'info' }));
    fireEvent.click(screen.getByRole('button', { name: 'error' }));

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.queryByText('Heads up')).not.toBeInTheDocument();
    expect(screen.getByText('Deployment failed')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.queryByText('Deployment failed')).not.toBeInTheDocument();
  });

  it('useToast throws outside the provider', async () => {
    const { useToast } = await import('./toast');
    function Orphan() {
      useToast();
      return null;
    }
    expect(() => render(<Orphan />)).toThrow(/within ToastProvider/);
  });
});
