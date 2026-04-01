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
      <ol className="flex items-center w-full">
        {steps.map((step, index) => {
          const isCompleted = completedSteps.includes(step.id);
          const isCurrent = step.id === currentStep;
          const isPast = index < currentIndex || isCompleted;
          const isLast = index === steps.length - 1;

          return (
            <li
              key={step.id}
              className={clsx('flex items-center', !isLast && 'flex-1')}
            >
              <div className="flex items-center gap-2 whitespace-nowrap">
                <div
                  className={clsx(
                    'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-medium',
                    isCompleted
                      ? 'bg-brand-600 text-white'
                      : isCurrent
                        ? 'border-2 border-brand-600 text-brand-600'
                        : 'border-2 border-gray-600 text-gray-400',
                  )}
                >
                  {isCompleted ? <Check className="h-4 w-4" /> : index + 1}
                </div>
                <span
                  className={clsx(
                    'text-xs font-medium hidden sm:inline',
                    isCurrent ? 'text-brand-600' : isPast ? 'text-white' : 'text-gray-400',
                  )}
                >
                  {step.label}
                </span>
              </div>

              {!isLast && (
                <div className="flex-1 mx-2 sm:mx-4">
                  <div
                    className={clsx(
                      'h-0.5 w-full rounded',
                      isPast || isCompleted ? 'bg-brand-600' : 'bg-gray-700',
                    )}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
