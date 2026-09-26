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

  const navSections = [
    {
      label: t('nav.section.overview'),
      items: [
        { path: '/', icon: LayoutDashboard, label: t('nav.dashboard') },
        { path: '/monitoring', icon: Activity, label: t('nav.monitoring') },
        { path: '/topology', icon: Network, label: t('nav.topology') },
      ],
    },
    {
      label: t('nav.section.deployRun'),
      items: [
        { path: '/marketplace', icon: Store, label: t('nav.marketplace') },
        { path: '/applications', icon: Code, label: t('nav.applications') },
        { path: '/templates', icon: Layers, label: t('nav.templates') },
        { path: '/services', icon: Boxes, label: t('nav.services') },
        { path: '/servers', icon: Server, label: t('nav.servers') },
        { path: '/jobs', icon: ListTodo, label: t('nav.jobs') },
      ],
    },
    {
      label: t('nav.section.dataNetwork'),
      items: [
        { path: '/dns', icon: Globe, label: t('nav.dns') },
        { path: '/backups', icon: Archive, label: t('nav.backups') },
        { path: '/disaster-recovery', icon: LifeBuoy, label: t('nav.disasterRecovery') },
      ],
    },
    {
      label: t('nav.section.organization'),
      items: [
        { path: '/audit', icon: Shield, label: t('nav.audit') },
        { path: '/members', icon: Users, label: t('nav.members') },
        { path: '/settings', icon: Settings, label: t('nav.settings') },
        { path: '/settings/security', icon: ShieldCheck, label: t('nav.security') },
        { path: '/settings/billing', icon: CreditCard, label: t('nav.billing') },
      ],
    },
  ];

  const isActive = (path: string) => {
    if (path === '/') return location.pathname === '/';
    return location.pathname.startsWith(path);
  };

  return (
    <div className="flex h-screen bg-zinc-50 dark:bg-zinc-950">
      {/* Sidebar */}
      <aside className="w-60 bg-white dark:bg-zinc-900 border-r border-zinc-200 dark:border-zinc-800 flex flex-col">
        {/* Org switcher */}
        <div className="p-4 border-b border-zinc-200 dark:border-zinc-800">
          <div className="relative">
            <button
              onClick={() => setOrgMenuOpen(!orgMenuOpen)}
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
            >
              <div className="text-left min-w-0">
                <div className="text-sm font-semibold text-zinc-900 dark:text-white truncate">
                  {currentOrg?.name || 'Homelab'}
                </div>
                <div className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                  {currentOrg?.plan || 'FREE'}
                </div>
              </div>
              <ChevronDown className="w-4 h-4 text-zinc-400 shrink-0" />
            </button>

            {orgMenuOpen && orgs.length > 1 && (
              <div className="absolute top-full left-0 right-0 mt-1 bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-lg shadow-lg z-50">
                {orgs.map((org) => (
                  <button
                    key={org.id}
                    onClick={() => {
                      switchOrg(org.id);
                      setOrgMenuOpen(false);
                    }}
                    className={clsx(
                      'w-full text-left px-3 py-2 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-700 first:rounded-t-lg last:rounded-b-lg',
                      org.id === currentOrg?.id
                        ? 'text-accent-600 font-medium'
                        : 'text-zinc-700 dark:text-zinc-300'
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
        <nav className="flex-1 overflow-y-auto p-3 space-y-5">
          {navSections.map(({ label, items }) => (
            <div key={label}>
              <p className="px-3 pb-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                {label}
              </p>
              <div className="space-y-0.5">
                {items.map(({ path, icon: Icon, label: itemLabel }) => (
                  <Link
                    key={path}
                    to={path}
                    className={clsx(
                      'relative flex items-center gap-2.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors duration-150',
                      isActive(path)
                        ? 'bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100'
                        : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100'
                    )}
                  >
                    {isActive(path) && (
                      <span className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-accent-500" />
                    )}
                    <Icon className="w-4 h-4 shrink-0" />
                    {itemLabel}
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </nav>

        {/* Footer */}
        <div className="p-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
          <button
            onClick={() => setTheme(resolved === 'dark' ? 'light' : 'dark')}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
          >
            {resolved === 'dark' ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            {resolved === 'dark' ? t('settings.themeLight') : t('settings.themeDark')}
          </button>

          <div className="flex items-center justify-between px-3 py-2">
            <div className="min-w-0">
              <p className="text-sm font-medium text-zinc-900 dark:text-white truncate">
                {user?.name}
              </p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">{user?.email}</p>
            </div>
            <AlertBell />
            <button
              onClick={logout}
              className="p-1.5 text-zinc-400 hover:text-red-500 transition-colors"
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
      className="relative p-1.5 text-zinc-400 hover:text-yellow-500 transition-colors"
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
