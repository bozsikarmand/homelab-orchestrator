/**
 * Per-job AbortSignal registry.
 *
 * The processor registers an AbortController when a job starts and aborts it
 * when the user requests cancellation. Long-running handlers (Terraform, SSH,
 * backups) can check the signal and stop early instead of running to completion.
 */

const jobSignals = new Map<string, AbortController>();

export function registerJobSignal(jobId: string): AbortSignal {
  // If a controller already exists for this job, reuse it so multiple
  // cancellation requests don't create orphaned controllers.
  const existing = jobSignals.get(jobId);
  if (existing) return existing.signal;

  const controller = new AbortController();
  jobSignals.set(jobId, controller);
  return controller.signal;
}

export function getJobSignal(jobId: string): AbortSignal | undefined {
  return jobSignals.get(jobId)?.signal;
}

export function abortJobSignal(jobId: string): boolean {
  const controller = jobSignals.get(jobId);
  if (controller) {
    controller.abort();
    return true;
  }
  return false;
}

export function unregisterJobSignal(jobId: string): void {
  jobSignals.delete(jobId);
}
