import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { run } from 'axe-core';
import LegalDocumentPage from './LegalDocumentPage';

vi.mock('../lib/api', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ content: 'Privacy policy content' }),
  },
}));

describe('LegalDocumentPage accessibility (F-P3-010 / F-P8-005)', () => {
  it('has no critical or serious axe violations', async () => {
    const { container } = render(
      <MemoryRouter>
        <LegalDocumentPage endpoint="/legal/privacy" title="Privacy Policy" />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(container.textContent).toContain('Privacy Policy');
    });

    const results = await run(container);
    const violations = results.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(violations).toHaveLength(0);
  });
});
