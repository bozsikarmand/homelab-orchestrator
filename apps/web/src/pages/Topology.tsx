import { useRef, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { Server, Boxes, Cloud, Globe, Router } from 'lucide-react';

const ICONS: Record<string, typeof Server> = {
  provider: Server,
  server: Server,
  service: Boxes,
  gateway: Cloud,
  network: Globe,
};

const COLORS: Record<string, string> = {
  provider: '#3b82f6',
  server: '#10b981',
  service: '#8b5cf6',
  gateway: '#f59e0b',
  network: '#6b7280',
};

export default function Topology() {
  const { t } = useTranslation();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 800, height: 400 });

  const { data, isLoading } = useQuery({
    queryKey: ['network-topology', orgId],
    queryFn: () => api.get<{ nodes: any[]; edges: any[] }>(`/network/topology/${orgId}`),
    enabled: !!orgId,
  });

  useEffect(() => {
    const update = () => {
      if (svgRef.current?.parentElement) {
        setSize({ width: svgRef.current.parentElement.clientWidth, height: 500 });
      }
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const nodes = data?.nodes || [];
  const edges = data?.edges || [];

  // Simple force-directed-ish layout: group by type columns
  const positions = new Map<string, { x: number; y: number }>();
  const typeGroups: Record<string, any[]> = {};
  for (const n of nodes) {
    if (!typeGroups[n.type]) typeGroups[n.type] = [];
    typeGroups[n.type].push(n);
  }
  const types = Object.keys(typeGroups);
  const colWidth = size.width / Math.max(types.length, 1);
  types.forEach((type, col) => {
    const group = typeGroups[type];
    group.forEach((n, i) => {
      positions.set(n.id, {
        x: colWidth * col + colWidth / 2,
        y: (size.height / (group.length + 1)) * (i + 1),
      });
    });
  });

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
          {t('topology.title')}
        </h1>
        <p className="text-zinc-500 dark:text-zinc-500">{t('topology.subtitle')}</p>
      </div>

      {isLoading ? (
        <p className="text-zinc-500">{t('common.loading')}</p>
      ) : nodes.length === 0 ? (
        <p className="text-zinc-500">{t('topology.empty')}</p>
      ) : (
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-4 border border-zinc-200 dark:border-zinc-800">
          <svg ref={svgRef} width={size.width} height={size.height} className="w-full">
            {edges.map((e, i) => {
              const from = positions.get(e.from);
              const to = positions.get(e.to);
              if (!from || !to) return null;
              return (
                <g key={i}>
                  <line
                    x1={from.x}
                    y1={from.y}
                    x2={to.x}
                    y2={to.y}
                    stroke="#9ca3af"
                    strokeWidth="1.5"
                  />
                  <text
                    x={(from.x + to.x) / 2}
                    y={(from.y + to.y) / 2 - 4}
                    className="text-[10px] fill-zinc-500"
                    textAnchor="middle"
                  >
                    {e.label}
                  </text>
                </g>
              );
            })}
            {nodes.map((n) => {
              const pos = positions.get(n.id)!;
              const Icon = ICONS[n.type] || Router;
              const color = COLORS[n.type] || '#6b7280';
              return (
                <g key={n.id} transform={`translate(${pos.x},${pos.y})`}>
                  <circle r="24" fill={color} opacity="0.15" />
                  <foreignObject x="-12" y="-12" width="24" height="24">
                    <Icon className="w-6 h-6" style={{ color }} />
                  </foreignObject>
                  <text
                    y="38"
                    textAnchor="middle"
                    className="text-xs fill-zinc-700 dark:fill-zinc-300"
                  >
                    {n.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}
