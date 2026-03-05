import { Routes, Route, Navigate, Outlet } from 'react-router-dom';
import { useState, useEffect } from 'react';
import { useAuth } from './lib/auth';
import { api } from './lib/api';
import Layout from './components/Layout';
import Login from './pages/Login';
import Setup from './pages/Setup';
import Dashboard from './pages/Dashboard';
import Servers from './pages/Servers';
import ServerDetail from './pages/ServerDetail';
import AddServer from './pages/AddServer';
import Marketplace from './pages/Marketplace';
import Jobs from './pages/Jobs';
import Services from './pages/Services';
import ServiceDetail from './pages/ServiceDetail';
import Audit from './pages/Audit';
import Settings from './pages/Settings';
import Security from './pages/Security';
import Billing from './pages/Billing';
import SsoCallback from './pages/SsoCallback';

function useSetupCheck() {
  const [setupComplete, setSetupComplete] = useState<boolean | null>(null);

  useEffect(() => {
    api
      .get<{ isComplete: boolean }>('/setup/status')
      .then((data) => setSetupComplete(data.isComplete))
      .catch(() => setSetupComplete(false));
  }, []);

  return setupComplete;
}

function SetupGuard({ children }: { children: React.ReactNode }) {
  const setupComplete = useSetupCheck();

  if (setupComplete === null) {
    return (
      <div className="flex h-screen items-center justify-center bg-gray-50 dark:bg-gray-950">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" />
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
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="flex h-screen items-center justify-center bg-gray-50 dark:bg-gray-950">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" />
          <span className="text-sm text-gray-500 dark:text-gray-400">Loading...</span>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return <Outlet />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<SetupGuard><Login /></SetupGuard>} />
      <Route path="/setup" element={<Setup />} />
      <Route path="/auth/sso/complete" element={<SsoCallback />} />
      <Route element={<ProtectedRoute />}>
        <Route element={<Layout />}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/servers" element={<Servers />} />
          <Route path="/servers/add" element={<AddServer />} />
          <Route path="/servers/:id" element={<ServerDetail />} />
          <Route path="/marketplace" element={<Marketplace />} />
          <Route path="/services" element={<Services />} />
          <Route path="/services/:id" element={<ServiceDetail />} />
          <Route path="/jobs" element={<Jobs />} />
          <Route path="/audit" element={<Audit />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/settings/security" element={<Security />} />
          <Route path="/settings/billing" element={<Billing />} />
        </Route>
      </Route>
    </Routes>
  );
}
