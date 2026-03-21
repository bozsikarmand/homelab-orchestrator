import { Job } from 'bullmq';
import { MonitorService } from '../../services/monitor.js';

export async function handleHealthCheck(_job: Job): Promise<void> {
  const monitor = new MonitorService();

  const results = await monitor.collectAll();
  await monitor.evaluateAlerts(results);
}
