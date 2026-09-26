import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Skeleton, CardSkeleton, TableSkeleton } from './Skeleton';

describe('Skeleton', () => {
  it('merges the base classes with a custom className', () => {
    const { container } = render(<Skeleton className="h-4 w-24" />);
    const div = container.firstChild as HTMLElement;
    expect(div).toHaveClass('animate-pulse');
    expect(div).toHaveClass('bg-zinc-200');
    expect(div).toHaveClass('rounded');
    expect(div).toHaveClass('h-4');
    expect(div).toHaveClass('w-24');
  });

  it('renders the bare skeleton without extra classes', () => {
    const { container } = render(<Skeleton />);
    expect(container.firstChild).toHaveClass('animate-pulse');
  });
});

describe('CardSkeleton', () => {
  it('renders a card shell with three skeleton lines', () => {
    const { container } = render(<CardSkeleton />);
    expect(container.querySelectorAll('.animate-pulse')).toHaveLength(3);
    expect(container.firstChild).toHaveClass('rounded-lg');
  });
});

describe('TableSkeleton', () => {
  it('renders five rows by default', () => {
    const { container } = render(<TableSkeleton />);
    const rows = container.querySelectorAll('.space-y-3 > div');
    expect(rows).toHaveLength(5);
    // four columns per row
    expect(rows[0].querySelectorAll('.animate-pulse')).toHaveLength(4);
  });

  it('honours a custom row count', () => {
    const { container } = render(<TableSkeleton rows={2} />);
    expect(container.querySelectorAll('.space-y-3 > div')).toHaveLength(2);
  });
});
