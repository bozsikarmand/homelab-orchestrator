import { Check } from 'lucide-react';
import clsx from 'clsx';

interface Step {
  id: string;
  label: string;
}

interface StepperProps {
  steps: Step[];
  currentStep: string;
  completedSteps: string[];
}

export function Stepper({ steps, currentStep, completedSteps }: StepperProps) {
  const currentIndex = steps.findIndex((s) => s.id === currentStep);

  return (
    <nav aria-label="Progress">
      <ol className="flex items-center">
        {steps.map((step, index) => {
          const isCompleted = completedSteps.includes(step.id);
          const isCurrent = step.id === currentStep;
          const isPast = index < currentIndex || isCompleted;

          return (
            <li
              key={step.id}
              className={clsx(
                'relative',
                index !== steps.length - 1 && 'pr-8 sm:pr-20 flex-1',
              )}
            >
              <div className="flex items-center">
                <div
                  className={clsx(
                    'relative flex h-8 w-8 items-center justify-center rounded-full',
                    isCompleted
                      ? 'bg-brand-600'
                      : isCurrent
                        ? 'border-2 border-brand-600 bg-white dark:bg-gray-900'
                        : 'border-2 border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900',
                  )}
                >
                  {isCompleted ? (
                    <Check className="h-5 w-5 text-white" />
                  ) : (
                    <span
                      className={clsx(
                        'text-sm font-medium',
                        isCurrent ? 'text-brand-600' : 'text-gray-500 dark:text-gray-400',
                      )}
                    >
                      {index + 1}
                    </span>
                  )}
                </div>

                <span
                  className={clsx(
                    'ml-3 text-sm font-medium',
                    isCurrent
                      ? 'text-brand-600'
                      : isPast
                        ? 'text-gray-900 dark:text-white'
                        : 'text-gray-500 dark:text-gray-400',
                  )}
                >
                  {step.label}
                </span>

                {index !== steps.length - 1 && (
                  <div className="absolute top-4 left-8 -ml-px mt-0.5 h-0.5 w-full sm:w-20">
                    <div
                      className={clsx(
                        'h-full',
                        isPast || isCompleted ? 'bg-brand-600' : 'bg-gray-300 dark:bg-gray-600',
                      )}
                    />
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
