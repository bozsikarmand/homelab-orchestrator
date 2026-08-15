import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Input, TextArea } from './Input';

describe('Input', () => {
  it('renders an input with the given placeholder', () => {
    render(<Input placeholder="Enter name" />);
    expect(screen.getByPlaceholderText('Enter name')).toBeInTheDocument();
  });

  it('shows an error message when error prop is provided', () => {
    render(<Input error="Required field" />);
    expect(screen.getByText('Required field')).toBeInTheDocument();
  });
});

describe('TextArea', () => {
  it('renders a textarea', () => {
    render(<TextArea placeholder="Description" />);
    expect(screen.getByPlaceholderText('Description')).toBeInTheDocument();
  });

  it('shows an error message when error prop is provided', () => {
    render(<TextArea error="Too short" />);
    expect(screen.getByText('Too short')).toBeInTheDocument();
  });
});
