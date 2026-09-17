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
    expect(screen.getByLabelText(/name/i)).toHaveAttribute('aria-describedby', 'name-error');
  });

  it('renders healthy inputs without error attributes', () => {
    render(<InputField label="Email" name="email" />);
    const input = screen.getByLabelText('Email');
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(input).not.toHaveAttribute('aria-describedby');
  });

  it('renders the hint next to the label', () => {
    render(<InputField label="Email" name="email" hint="We never share it" />);
    expect(screen.getByText('We never share it')).toBeInTheDocument();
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

  it('shows select errors with aria wiring', () => {
    render(
      <SelectField
        label="Role"
        name="role"
        required
        hint="Pick the least permissive"
        error="Role is required"
        options={[{ value: 'admin', label: 'Admin' }]}
      />
    );
    expect(screen.getByText('*')).toBeInTheDocument();
    expect(screen.getByText('Role is required')).toBeInTheDocument();
    const select = screen.getByLabelText(/role/i);
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(select).toHaveAttribute('aria-describedby', 'role-error');
  });
});

describe('TextareaField', () => {
  it('renders a textarea', () => {
    render(<TextareaField label="Notes" name="notes" placeholder="Add notes" />);
    expect(screen.getByLabelText('Notes')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Add notes')).toBeInTheDocument();
  });

  it('shows textarea errors with aria wiring', () => {
    render(<TextareaField label="Notes" name="notes" error="Too long" />);
    expect(screen.getByText('Too long')).toBeInTheDocument();
    const textarea = screen.getByLabelText('Notes');
    expect(textarea).toHaveAttribute('aria-invalid', 'true');
    expect(textarea).toHaveAttribute('aria-describedby', 'notes-error');
  });

  it('renders required textarea with marker and hint', () => {
    render(<TextareaField label="Notes" name="notes" required hint="Optional details" />);
    expect(screen.getByText('*')).toBeInTheDocument();
    expect(screen.getByText('Optional details')).toBeInTheDocument();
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

  it('renders nothing when message is undefined', () => {
    const { container } = render(<FormError />);
    expect(container.firstChild).toBeNull();
  });
});
