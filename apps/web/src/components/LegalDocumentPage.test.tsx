import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import LegalDocumentPage from './LegalDocumentPage';
import Privacy from '../pages/Privacy';
import Terms from '../pages/Terms';
import Dpa from '../pages/Dpa';

const mockGet = vi.fn();

vi.mock('../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => mockGet(...args),
  },
}));

describe('LegalDocumentPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetches and displays the legal document content', async () => {
    mockGet.mockResolvedValue({ content: 'Privacy policy content' });
    render(
      <MemoryRouter>
        <LegalDocumentPage endpoint="/legal/privacy" title="Privacy Policy" />
      </MemoryRouter>
    );
    expect(screen.getByText('Privacy Policy')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('Privacy policy content')).toBeInTheDocument();
    });
    expect(mockGet).toHaveBeenCalledWith('/legal/privacy');
  });

  it('shows an error message when fetching fails', async () => {
    mockGet.mockRejectedValue(new Error('Network error'));
    render(
      <MemoryRouter>
        <LegalDocumentPage endpoint="/legal/privacy" title="Privacy Policy" />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText(/unable to load the document/i)).toBeInTheDocument();
    });
  });
});

describe('Legal pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Privacy renders with the correct title and endpoint', async () => {
    mockGet.mockResolvedValue({ content: 'Privacy' });
    render(
      <MemoryRouter>
        <Privacy />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Privacy Policy')).toBeInTheDocument();
    });
    expect(mockGet).toHaveBeenCalledWith('/legal/privacy');
  });

  it('Terms renders with the correct title and endpoint', async () => {
    mockGet.mockResolvedValue({ content: 'Terms' });
    render(
      <MemoryRouter>
        <Terms />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Terms of Service')).toBeInTheDocument();
    });
    expect(mockGet).toHaveBeenCalledWith('/legal/terms');
  });

  it('Dpa renders with the correct title and endpoint', async () => {
    mockGet.mockResolvedValue({ content: 'DPA' });
    render(
      <MemoryRouter>
        <Dpa />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Data Processing Agreement')).toBeInTheDocument();
    });
    expect(mockGet).toHaveBeenCalledWith('/legal/dpa');
  });
});
