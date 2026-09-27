import { Component, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { captureException } from '../lib/error-tracking';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error?: Error;
}

/**
 * Route-level error boundary. Without it, any render-time exception in a
 * lazy-loaded route produced a white screen; now the app shell survives and
 * the user can retry without a full reload.
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error): void {
    console.error('Route render failed:', error);
    captureException(error, { source: 'ErrorBoundary' });
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4 p-8 text-center">
        <div>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
            <ErrorBoundaryText />
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-500">
            {this.state.error?.message}
          </p>
        </div>
        <button
          onClick={() => this.setState({ hasError: false, error: undefined })}
          className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700"
        >
          <RetryText />
        </button>
      </div>
    );
  }
}

function ErrorBoundaryText() {
  const { t } = useTranslation();
  return <>{t('errors.renderFailed', { defaultValue: 'Something went wrong' })}</>;
}

function RetryText() {
  const { t } = useTranslation();
  return <>{t('errors.tryAgain', { defaultValue: 'Try again' })}</>;
}
