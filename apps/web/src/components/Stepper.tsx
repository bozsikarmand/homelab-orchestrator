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
  const currentIndex = steps.findIndex((s) => s.id === currentStep);
  const progress = (currentIndex / (steps.length - 1)) * 100;

  return (
    <div className="space-y-2">
      <div className="flex justify-between text-xs text-gray-400">
        <span>Step {currentIndex + 1} of {steps.length}</span>
        <span className="text-brand-500 font-medium">{steps[currentIndex]?.label}</span>
      </div>
      <div className="h-1.5 bg-gray-700 rounded-full">
        <div
          className="h-1.5 bg-brand-600 rounded-full transition-all duration-500"
          style={{ width: `${progress}%` }}
        />
      </div>
    </div>
  );
}
