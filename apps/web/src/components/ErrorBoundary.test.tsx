import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ErrorBoundary from './ErrorBoundary';
import { captureException } from '../lib/error-tracking';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? _key,
  }),
}));

vi.mock('../lib/error-tracking', () => ({
  captureException: vi.fn(),
  initErrorTracking: vi.fn(),
}));

function Throwing({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error('route exploded');
  return <p>route content</p>;
}

describe('ErrorBoundary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders children while they render cleanly', () => {
    render(
      <ErrorBoundary>
        <Throwing shouldThrow={false} />
      </ErrorBoundary>
    );
    expect(screen.getByText('route content')).toBeInTheDocument();
  });

  it('catches render errors and shows the fallback with retry', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary>
        <Throwing shouldThrow />
      </ErrorBoundary>
    );

    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByText('route exploded')).toBeInTheDocument();
    expect(captureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ source: 'ErrorBoundary' })
    );
    consoleSpy.mockRestore();
  });

  it('retry resets the boundary and re-renders children', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    let shouldThrow = true;
    function Flaky() {
      if (shouldThrow) throw new Error('route exploded');
      return <p>route content</p>;
    }

    render(
      <ErrorBoundary>
        <Flaky />
      </ErrorBoundary>
    );

    expect(screen.getByText('Something went wrong')).toBeInTheDocument();

    // after retry the child renders fine again
    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('route content')).toBeInTheDocument();
  });
});
