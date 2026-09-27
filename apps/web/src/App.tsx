import { Routes, Route, Navigate, Outlet } from 'react-router-dom';
import { useState, useEffect, lazy } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from './lib/auth';
import { api } from './lib/api';
import Layout from './components/Layout';
import MfaEnrollmentGate from './components/MfaEnrollmentGate';
import ErrorBoundary from './components/ErrorBoundary';
import { CookieConsent } from './components/CookieConsent';
import Login from './pages/Login';
import ForgotPassword from './pages/ForgotPassword';
import Setup from './pages/Setup';
import SsoCallback from './pages/SsoCallback';
import KeycloakCallback from './pages/KeycloakCallback';
import Privacy from './pages/Privacy';
import Terms from './pages/Terms';
import Dpa from './pages/Dpa';
import Accessibility from './pages/Accessibility';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Servers = lazy(() => import('./pages/Servers'));
const ServerDetail = lazy(() => import('./pages/ServerDetail'));
const AddServer = lazy(() => import('./pages/AddServer'));
const Marketplace = lazy(() => import('./pages/Marketplace'));
const Templates = lazy(() => import('./pages/Templates'));
const Applications = lazy(() => import('./pages/Applications'));
const Jobs = lazy(() => import('./pages/Jobs'));
const Services = lazy(() => import('./pages/Services'));
const ServiceDetail = lazy(() => import('./pages/ServiceDetail'));
const Audit = lazy(() => import('./pages/Audit'));
const Members = lazy(() => import('./pages/Members'));
const Settings = lazy(() => import('./pages/Settings'));
const Security = lazy(() => import('./pages/Security'));
const Billing = lazy(() => import('./pages/Billing'));
const Backups = lazy(() => import('./pages/Backups'));
const Monitoring = lazy(() => import('./pages/Monitoring'));
const Topology = lazy(() => import('./pages/Topology'));
const Dns = lazy(() => import('./pages/Dns'));
const DisasterRecovery = lazy(() => import('./pages/DisasterRecovery'));

function useSetupCheck() {
  const [setupComplete, setSetupComplete] = useState<boolean | null>(null);
  const [apiError, setApiError] = useState(false);

  useEffect(() => {
    api
      .get<{ isComplete: boolean }>('/setup/status')
      .then((data) => {
        setSetupComplete(data.isComplete);
        setApiError(false);
      })
      .catch(() => {
        // API unreachable — don't redirect to setup, show error instead
        setApiError(true);
      });
  }, []);

  return { setupComplete, apiError };
}

function SetupGuard({ children }: { children: React.ReactNode }) {
  const { setupComplete, apiError } = useSetupCheck();

  if (apiError) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <div className="flex flex-col items-center gap-4 text-center">
          <div className="text-4xl">&#x26A0;</div>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            API Unreachable
          </h2>
          <p className="text-sm text-zinc-500 dark:text-zinc-500">
            Cannot connect to the backend API. Please check that the server is running.
          </p>
          <button
            onClick={() => window.location.reload()}
            className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (setupComplete === null) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-accent-600 border-t-transparent" />
        </div>
      </div>
    );
  }

  if (!setupComplete) {
    return <Navigate to="/setup" replace />;
  }

  return <>{children}</>;
}

function ProtectedRoute() {
  const { t } = useTranslation();
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-accent-600 border-t-transparent" />
          <span className="text-sm text-zinc-500 dark:text-zinc-500">{t('common.loading')}</span>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return (
    <MfaEnrollmentGate>
      <ErrorBoundary>
        <Outlet />
      </ErrorBoundary>
    </MfaEnrollmentGate>
  );
}

export default function App() {
  return (
    <>
      <Routes>
        <Route
          path="/login"
          element={
            <SetupGuard>
              <Login />
            </SetupGuard>
          }
        />
        <Route
          path="/forgot-password"
          element={
            <SetupGuard>
              <ForgotPassword />
            </SetupGuard>
          }
        />
        <Route path="/setup" element={<Setup />} />
        <Route path="/auth/sso/complete" element={<SsoCallback />} />
        <Route path="/auth/callback" element={<KeycloakCallback />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/dpa" element={<Dpa />} />
        <Route path="/accessibility" element={<Accessibility />} />
        <Route element={<ProtectedRoute />}>
          <Route element={<Layout />}>
            <Route path="/" element={<Dashboard />} />
            <Route path="/servers" element={<Servers />} />
            <Route path="/servers/add" element={<AddServer />} />
            <Route path="/servers/:id" element={<ServerDetail />} />
            <Route path="/marketplace" element={<Marketplace />} />
            <Route path="/templates" element={<Templates />} />
            <Route path="/applications" element={<Applications />} />
            <Route path="/services" element={<Services />} />
            <Route path="/services/:id" element={<ServiceDetail />} />
            <Route path="/jobs" element={<Jobs />} />
            <Route path="/backups" element={<Backups />} />
            <Route path="/monitoring" element={<Monitoring />} />
            <Route path="/topology" element={<Topology />} />
            <Route path="/dns" element={<Dns />} />
            <Route path="/disaster-recovery" element={<DisasterRecovery />} />
            <Route path="/audit" element={<Audit />} />
            <Route path="/members" element={<Members />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/settings/security" element={<Security />} />
            <Route path="/settings/billing" element={<Billing />} />
          </Route>
        </Route>
      </Routes>
      <CookieConsent />
    </>
  );
}
