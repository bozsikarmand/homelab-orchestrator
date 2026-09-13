// Dependency-graph topological sort shared by the org graph and deploy-chain routes.
export function topoSort(
  services: Array<{ id: string; dependsOn: string[] }>,

  edges: { from: string; to: string }[]
) {
  const inDegree = new Map<string, number>();

  for (const s of services) inDegree.set(s.id, 0);

  for (const e of edges) inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);

  const queue = services.filter((s) => (inDegree.get(s.id) || 0) === 0).map((s) => s.id);

  const order: string[] = [];

  while (queue.length > 0) {
    const id = queue.shift()!;

    order.push(id);

    for (const e of edges.filter((e) => e.from === id)) {
      const next = (inDegree.get(e.to) || 0) - 1;

      inDegree.set(e.to, next);

      if (next === 0) queue.push(e.to);
    }
  }

  return { order, cycle: order.length !== services.length };
}
