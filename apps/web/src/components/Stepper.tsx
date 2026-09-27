import { useTranslation } from 'react-i18next';

interface Step {
  id: string;
  label: string;
}

interface StepperProps {
  steps: Step[];
  currentStep: string;
  completedSteps: string[];
}

export function Stepper({ steps, currentStep }: StepperProps) {
  const { t } = useTranslation();
  const currentIndex = steps.findIndex((s) => s.id === currentStep);
  const progress = (currentIndex / (steps.length - 1)) * 100;

  return (
    <div className="space-y-2">
      <div className="flex justify-between text-xs text-zinc-500">
        <span>{t('common.stepOf', { current: currentIndex + 1, total: steps.length })}</span>
        <span className="text-accent-500 font-medium">{steps[currentIndex]?.label}</span>
      </div>
      <div className="h-1.5 bg-zinc-700 rounded-full">
        <div
          className="h-1.5 bg-accent-600 rounded-full transition-colors duration-150"
          style={{ width: `${progress}%` }}
        />
      </div>
    </div>
  );
}
