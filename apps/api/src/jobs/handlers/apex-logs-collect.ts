import { Job } from 'bullmq';
import { collectApexLogs } from '../../services/apex/logs.js';

export async function handleApexLogsCollect(_job: Job): Promise<void> {
  await collectApexLogs();
}
