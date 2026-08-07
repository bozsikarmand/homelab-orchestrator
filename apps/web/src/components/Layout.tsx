import { Link, Outlet, useLocation } from 'react-router-dom';
import { Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { useTheme } from '../lib/theme';
import { CardSkeleton } from './Skeleton';
import clsx from 'clsx';
import {
  LayoutDashboard,
  Server,
  Store,
  Boxes,
  Layers,
  Code,
  ListTodo,
  Shield,
  ShieldCheck,
  Settings,
  CreditCard,
  Archive,
  Activity,
  Network,
  Globe,
  LogOut,
  Moon,
  Sun,
  ChevronDown,
  Bell,
  Users,
  LifeBuoy,
} from 'lucide-react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';

export default function Layout() {
  const { t } = useTranslation();
  const { user, currentOrg, orgs, logout, switchOrg } = useAuth();
  const { resolved, setTheme } = useTheme();
  const location = useLocation();
  const [orgMenuOpen, setOrgMenuOpen] = useState(false);

  const navItems = [
    { path: '/', icon: LayoutDashboard, label: t('nav.dashboard') },
    { path: '/servers', icon: Server, label: t('nav.servers') },
    { path: '/marketplace', icon: Store, label: t('nav.marketplace') },
    { path: '/templates', icon: Layers, label: t('nav.templates') },
    { path: '/services', icon: Boxes, label: t('nav.services') },
    { path: '/applications', icon: Code, label: 'Applications' },
    { path: '/jobs', icon: ListTodo, label: t('nav.jobs') },
    { path: '/monitoring', icon: Activity, label: t('nav.monitoring') },
    { path: '/topology', icon: Network, label: t('nav.topology') },
    { path: '/dns', icon: Globe, label: t('nav.dns') },
    { path: '/backups', icon: Archive, label: t('nav.backups') },
    { path: '/disaster-recovery', icon: LifeBuoy, label: t('nav.disasterRecovery') },
    { path: '/audit', icon: Shield, label: t('nav.audit') },
    { path: '/members', icon: Users, label: t('nav.members') },
    { path: '/settings', icon: Settings, label: t('nav.settings') },
    { path: '/settings/security', icon: ShieldCheck, label: t('nav.security') },
    { path: '/settings/billing', icon: CreditCard, label: t('nav.billing') },
  ];

  const isActive = (path: string) => {
    if (path === '/') return location.pathname === '/';
    return location.pathname.startsWith(path);
  };

  return (
    <div className="flex h-screen bg-gray-50 dark:bg-gray-950">
      {/* Sidebar */}
      <aside className="w-64 bg-white dark:bg-gray-900 border-r border-gray-200 dark:border-gray-800 flex flex-col">
        {/* Org switcher */}
        <div className="p-4 border-b border-gray-200 dark:border-gray-800">
          <div className="relative">
            <button
              onClick={() => setOrgMenuOpen(!orgMenuOpen)}
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
            >
              <div className="text-left min-w-0">
                <div className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                  {currentOrg?.name || 'Homelab'}
                </div>
                <div className="text-xs text-gray-500 dark:text-gray-400 truncate">
                  {currentOrg?.plan || 'FREE'}
                </div>
              </div>
              <ChevronDown className="w-4 h-4 text-gray-400 shrink-0" />
            </button>

            {orgMenuOpen && orgs.length > 1 && (
              <div className="absolute top-full left-0 right-0 mt-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-50">
                {orgs.map((org) => (
                  <button
                    key={org.id}
                    onClick={() => {
                      switchOrg(org.id);
                      setOrgMenuOpen(false);
                    }}
                    className={clsx(
                      'w-full text-left px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 first:rounded-t-lg last:rounded-b-lg',
                      org.id === currentOrg?.id
                        ? 'text-brand-600 font-medium'
                        : 'text-gray-700 dark:text-gray-300',
                    )}
                  >
                    {org.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Navigation */}
        <nav className="flex-1 p-3 space-y-1">
          {navItems.map(({ path, icon: Icon, label }) => (
            <Link
              key={path}
              to={path}
              className={clsx(
                'flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors',
                isActive(path)
                  ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300'
                  : 'text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800',
              )}
            >
              <Icon className="w-5 h-5" />
              {label}
            </Link>
          ))}
        </nav>

        {/* Footer */}
        <div className="p-3 border-t border-gray-200 dark:border-gray-800 space-y-2">
          <button
            onClick={() => setTheme(resolved === 'dark' ? 'light' : 'dark')}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
          >
            {resolved === 'dark' ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            {resolved === 'dark' ? t('settings.themeLight') : t('settings.themeDark')}
          </button>

          <div className="flex items-center justify-between px-3 py-2">
            <div className="min-w-0">
              <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
                {user?.name}
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                {user?.email}
              </p>
            </div>
            <AlertBell />
            <button
              onClick={logout}
              className="p-1.5 text-gray-400 hover:text-red-500 transition-colors"
              title={t('auth.logout')}
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main content */}
      <main className="flex-1 overflow-y-auto">
        {currentOrg?.requireMfa && !user?.mfaEnrolled && (
          <div className="bg-red-50 dark:bg-red-900/20 border-b border-red-200 dark:border-red-900/30 px-6 py-3">
            <div className="max-w-7xl mx-auto flex items-center justify-between">
              <p className="text-sm text-red-800 dark:text-red-200">
                {t('security.orgMfaRequiredBanner')}
              </p>
              <Link
                to="/settings/security"
                className="text-sm font-medium text-red-800 dark:text-red-200 underline hover:text-red-900 dark:hover:text-red-100"
              >
                {t('security.setupMfa')}
              </Link>
            </div>
          </div>
        )}
        <div className="max-w-7xl mx-auto p-6">
          <Suspense fallback={<CardSkeleton />}>
            <Outlet />
          </Suspense>
        </div>
      </main>
    </div>
  );
}

function AlertBell() {
  const { t } = useTranslation();
  const { data } = useQuery({
    queryKey: ['firing-alerts-count'],
    queryFn: () => api.get<{ alerts: any[] }>('/monitoring/alerts?status=FIRING'),
    refetchInterval: 30000,
  });

  const count = data?.alerts?.length ?? 0;

  return (
    <Link
      to="/monitoring"
      className="relative p-1.5 text-gray-400 hover:text-yellow-500 transition-colors"
      title={count > 0 ? t('monitoring.activeAlertsCount', { count }) : t('monitoring.noAlerts')}
    >
      <Bell className="w-4 h-4" />
      {count > 0 && (
        <span className="absolute -top-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-red-500 text-[9px] font-bold text-white">
          {count > 9 ? '9+' : count}
        </span>
      )}
    </Link>
  );
}
