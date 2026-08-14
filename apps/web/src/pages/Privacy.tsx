import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { Server, ArrowLeft } from 'lucide-react';

export default function Privacy() {
  const [content, setContent] = useState<string>('');
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get<{ content: string }>('/legal/privacy')
      .then((data) => setContent(data.content))
      .catch(() => setError('Unable to load the privacy policy. Please try again later.'));
  }, []);

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950">
      <div className="mx-auto max-w-3xl px-4 py-12">
        <div className="mb-8 flex items-center gap-3">
          <div className="rounded-lg bg-brand-600 p-2">
            <Server className="h-6 w-6 text-white" />
          </div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Homelab</h1>
        </div>

        {error ? (
          <div className="rounded-lg bg-red-50 dark:bg-red-900/30 p-4 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-800">
            {error}
          </div>
        ) : (
          <div className="rounded-xl bg-white dark:bg-gray-900 p-8 shadow-sm border border-gray-200 dark:border-gray-800">
            <pre className="whitespace-pre-wrap font-sans text-sm text-gray-700 dark:text-gray-300">
              {content}
            </pre>
          </div>
        )}

        <div className="mt-8">
          <Link
            to="/login"
            className="inline-flex items-center gap-1 text-sm text-brand-600 hover:text-brand-500"
          >
            <ArrowLeft className="w-4 h-4" /> Back to login
          </Link>
        </div>
      </div>
    </div>
  );
}
