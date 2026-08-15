import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Stepper } from './Stepper';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (key === 'common.stepOf') return `Step ${options?.current} of ${options?.total}`;
      return key;
    },
  }),
}));

describe('Stepper', () => {
  it('renders the current step label and progress', () => {
    render(
      <Stepper
        steps={[
          { id: 'welcome', label: 'Welcome' },
          { id: 'provider', label: 'Provider' },
          { id: 'complete', label: 'Complete' },
        ]}
        currentStep="provider"
        completedSteps={['welcome']}
      />
    );
    expect(screen.getByText('Step 2 of 3')).toBeInTheDocument();
    expect(screen.getByText('Provider')).toBeInTheDocument();
  });
});
