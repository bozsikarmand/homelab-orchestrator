import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import { api } from '../lib/api';
import { Server, ArrowLeft } from 'lucide-react';

interface LegalDocumentPageProps {
  endpoint: string;
  title: string;
  backTo?: string;
  backLabel?: string;
}

export default function LegalDocumentPage({
  endpoint,
  title,
  backTo = '/login',
  backLabel = 'Back to login',
}: LegalDocumentPageProps) {
  const [content, setContent] = useState<string>('');
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get<{ content: string }>(endpoint)
      .then((data) => setContent(data.content))
      .catch(() => setError('Unable to load the document. Please try again later.'));
  }, [endpoint]);

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950">
      <div className="mx-auto max-w-3xl px-4 py-12">
        <div className="mb-8 flex items-center gap-3">
          <div className="rounded-lg bg-accent-600 p-2">
            <Server className="h-6 w-6 text-white" />
          </div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{title}</h1>
        </div>

        {error ? (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-600 dark:border-red-800 dark:bg-red-900/30 dark:text-red-400">
            {error}
          </div>
        ) : (
          <div className="rounded-xl border border-gray-200 bg-white p-8 shadow-sm dark:border-gray-800 dark:bg-gray-900">
            <div className="prose max-w-none text-sm text-gray-700 dark:prose-invert dark:text-gray-300 prose-headings:text-gray-900 dark:prose-headings:text-white prose-a:text-accent-600 dark:prose-a:text-accent-400">
              <ReactMarkdown>{content}</ReactMarkdown>
            </div>
          </div>
        )}

        <div className="mt-8 flex gap-4">
          <Link
            to={backTo}
            className="inline-flex items-center gap-1 text-sm text-accent-600 hover:text-accent-500"
          >
            <ArrowLeft className="h-4 w-4" /> {backLabel}
          </Link>
        </div>
      </div>
    </div>
  );
}
