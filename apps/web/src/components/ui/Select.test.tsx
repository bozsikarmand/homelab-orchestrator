import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Select } from './Select';

describe('Select', () => {
  it('renders options', () => {
    render(
      <Select>
        <option value="a">A</option>
        <option value="b">B</option>
      </Select>
    );
    expect(screen.getByRole('combobox')).toBeInTheDocument();
    expect(screen.getByText('A')).toBeInTheDocument();
    expect(screen.getByText('B')).toBeInTheDocument();
  });

  it('shows an error message when error prop is provided', () => {
    render(
      <Select error="Invalid choice">
        <option value="">--</option>
      </Select>
    );
    expect(screen.getByText('Invalid choice')).toBeInTheDocument();
  });
});
