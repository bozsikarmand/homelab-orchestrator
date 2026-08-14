import { useState, useEffect, useCallback } from 'react';
import { api } from './api';

export type SetupStep =
  'welcome' | 'provider' | 'email' | 'admin' | 'security' | 'services' | 'backups' | 'complete';

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
  secure: boolean;
}

export interface AdminConfig {
  name: string;
  email: string;
  password: string;
  orgName: string;
}

export interface ProviderConfig {
  type: string;
  name: string;
  credentials: Record<string, unknown>;
}

export interface SetupStatus {
  isComplete: boolean;
  currentStep: SetupStep;
  completedSteps: string[];
  providers: {
    provider?: boolean;
    email?: boolean;
  };
  hasAdmin: boolean;
}

export function useSetup() {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [currentStep, setCurrentStep] = useState<SetupStep>('welcome');

  const fetchStatus = useCallback(async () => {
    try {
      const data = await api.get<SetupStatus>('/setup/status');
      setStatus(data);
      setCurrentStep(data.currentStep);
    } catch {
      setStatus(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  const completeWelcome = async () => {
    const data = await api.post<{ success: boolean; status: SetupStatus }>('/setup/welcome');
    setStatus(data.status);
    setCurrentStep('provider');
  };

  const testProvider = async (config: ProviderConfig) => {
    return api.post<{
      success: boolean;
      message: string;
      nodes?: string[];
      nodeCount?: number;
      error?: string;
    }>('/setup/provider/test', config);
  };

  const saveProvider = async (config: ProviderConfig) => {
    const data = await api.post<{ success: boolean; status: SetupStatus }>(
      '/setup/provider',
      config
    );
    setStatus(data.status);
  };

  const testEmail = async (config: SmtpConfig) => {
    return api.post<{ success: boolean; error?: string }>('/setup/email/test', config);
  };

  const saveEmail = async (config: SmtpConfig | null) => {
    const body = config ? config : { skip: true };
    const data = await api.post<{ success: boolean; status: SetupStatus }>('/setup/email', body);
    setStatus(data.status);
  };

  const createAdmin = async (config: AdminConfig) => {
    const data = await api.post<{ success: boolean; status: SetupStatus }>('/setup/admin', config);
    setStatus(data.status);
  };

  const completeSetup = async () => {
    const data = await api.post<{ success: boolean; status: SetupStatus }>('/setup/complete');
    setStatus(data.status);
  };

  return {
    status,
    isLoading,
    currentStep,
    setCurrentStep,
    completeWelcome,
    testProvider,
    saveProvider,
    testEmail,
    saveEmail,
    createAdmin,
    completeSetup,
  };
}
