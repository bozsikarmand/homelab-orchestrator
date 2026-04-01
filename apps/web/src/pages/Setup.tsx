import { useNavigate } from 'react-router-dom';
import { useSetup, type SetupStep } from '../lib/setup';
import { Stepper } from '../components/Stepper';
import { WelcomeStep } from './setup/WelcomeStep';
import { ProviderStep } from './setup/ProviderStep';
import { EmailStep } from './setup/EmailStep';
import { AdminStep } from './setup/AdminStep';
import { SecurityStep } from './setup/SecurityStep';
import { CoreServicesStep } from './setup/CoreServicesStep';
import { BackupsStep } from './setup/BackupsStep';
import { CompleteStep } from './setup/CompleteStep';
import { Loader2 } from 'lucide-react';

const STEPS = [
  { id: 'welcome', label: 'Welcome' },
  { id: 'provider', label: 'Provider' },
  { id: 'email', label: 'Email' },
  { id: 'admin', label: 'Admin' },
  { id: 'security', label: 'Security' },
  { id: 'services', label: 'Services' },
  { id: 'backups', label: 'Backups' },
  { id: 'complete', label: 'Complete' },
];

export default function Setup() {
  const navigate = useNavigate();
  const { status, isLoading, currentStep, setCurrentStep, completeWelcome } = useSetup();

  const handleWelcomeNext = async () => {
    await completeWelcome();
  };

  const handleBack = () => {
    const stepIndex = STEPS.findIndex((s) => s.id === currentStep);
    if (stepIndex > 0) {
      setCurrentStep(STEPS[stepIndex - 1].id as SetupStep);
    }
  };

  const handleNext = () => {
    const stepIndex = STEPS.findIndex((s) => s.id === currentStep);
    if (stepIndex < STEPS.length - 1) {
      setCurrentStep(STEPS[stepIndex + 1].id as SetupStep);
    }
  };

  const handleComplete = () => {
    navigate('/login');
  };

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-950">
        <div className="flex items-center gap-3 text-gray-500 dark:text-gray-400">
          <Loader2 className="h-6 w-6 animate-spin" />
          <span>Loading setup...</span>
        </div>
      </div>
    );
  }

  if (status?.isComplete) {
    navigate('/login');
    return null;
  }

  const renderStep = () => {
    switch (currentStep) {
      case 'welcome':
        return <WelcomeStep onNext={handleWelcomeNext} />;
      case 'provider':
        return <ProviderStep onNext={handleNext} onBack={handleBack} />;
      case 'email':
        return <EmailStep onNext={handleNext} onBack={handleBack} />;
      case 'admin':
        return <AdminStep onNext={handleNext} onBack={handleBack} />;
      case 'security':
        return <SecurityStep onNext={handleNext} onBack={handleBack} />;
      case 'services':
        return <CoreServicesStep onNext={handleNext} onBack={handleBack} />;
      case 'backups':
        return <BackupsStep onNext={handleNext} onBack={handleBack} />;
      case 'complete':
        return <CompleteStep onComplete={handleComplete} />;
      default:
        return <WelcomeStep onNext={handleWelcomeNext} />;
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-3xl mx-auto">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Homelab Orchestrator</h1>
          <p className="text-gray-600 dark:text-gray-400">Initial Setup</p>
        </div>

        <div className="mb-8 overflow-x-auto pb-4">
          <Stepper
            steps={STEPS}
            currentStep={currentStep}
            completedSteps={status?.completedSteps || []}
          />
        </div>

        <div className="bg-white dark:bg-gray-800 shadow-lg rounded-xl p-8">
          {renderStep()}
        </div>
      </div>
    </div>
  );
}
