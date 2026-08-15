import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StatusBadge } from './StatusBadge';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, defaultValue?: string) => defaultValue || key,
  }),
}));

describe('StatusBadge', () => {
  it('renders the provided status label', () => {
    render(<StatusBadge status="RUNNING" />);
    expect(screen.getByText('RUNNING')).toBeInTheDocument();
  });

  it('falls back to the raw status when no translation is given', () => {
    render(<StatusBadge status="CUSTOM_STATUS" />);
    expect(screen.getByText('CUSTOM_STATUS')).toBeInTheDocument();
  });

  it('includes a title attribute for accessibility', () => {
    render(<StatusBadge status="READY" />);
    expect(screen.getByText('READY')).toHaveAttribute('title');
  });
});
