import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { run } from 'axe-core';
import Accessibility from './Accessibility';

const mockGet = vi.fn();

vi.mock('../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => mockGet(...args),
  },
}));

describe('Accessibility page (F-P3-010 / F-P8-005)', () => {
  it('fetches and displays the accessibility statement', async () => {
    mockGet.mockResolvedValue({ content: 'Accessibility statement content' });
    render(
      <MemoryRouter>
        <Accessibility />
      </MemoryRouter>
    );
    expect(screen.getByText('Accessibility Statement')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('Accessibility statement content')).toBeInTheDocument();
    });
    expect(mockGet).toHaveBeenCalledWith('/legal/accessibility');
  });

  it('has no critical or serious axe violations', async () => {
    mockGet.mockResolvedValue({ content: 'Accessibility statement content' });
    const { container } = render(
      <MemoryRouter>
        <Accessibility />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(container.textContent).toContain('Accessibility Statement');
    });

    const results = await run(container);
    const violations = results.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(violations).toHaveLength(0);
  });
});
