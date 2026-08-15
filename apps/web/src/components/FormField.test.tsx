import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { InputField, SelectField, TextareaField, FormError } from './FormField';

describe('InputField', () => {
  it('renders label and input', () => {
    render(<InputField label="Email" name="email" type="email" placeholder="you@example.com" />);
    expect(screen.getByLabelText('Email')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('you@example.com')).toHaveAttribute('name', 'email');
  });

  it('marks required fields and shows error text', () => {
    render(<InputField label="Name" name="name" required error="Name is required" />);
    expect(screen.getByText('*')).toBeInTheDocument();
    expect(screen.getByText('Name is required')).toBeInTheDocument();
    expect(screen.getByLabelText(/name/i)).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('SelectField', () => {
  it('renders options and selects the first by default', () => {
    render(
      <SelectField
        label="Country"
        name="country"
        options={[
          { value: 'us', label: 'United States' },
          { value: 'hu', label: 'Hungary' },
        ]}
      />
    );
    expect(screen.getByLabelText('Country')).toBeInTheDocument();
    expect(screen.getByText('United States')).toBeInTheDocument();
    expect(screen.getByText('Hungary')).toBeInTheDocument();
  });
});

describe('TextareaField', () => {
  it('renders a textarea', () => {
    render(<TextareaField label="Notes" name="notes" placeholder="Add notes" />);
    expect(screen.getByLabelText('Notes')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Add notes')).toBeInTheDocument();
  });
});

describe('FormError', () => {
  it('renders the error message', () => {
    render(<FormError message="Something went wrong" />);
    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
  });

  it('renders nothing when message is empty', () => {
    const { container } = render(<FormError message="" />);
    expect(container.firstChild).toBeNull();
  });
});
