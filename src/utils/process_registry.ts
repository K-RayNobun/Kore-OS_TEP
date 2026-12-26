// src/utils/process_registry.ts
// Tools report the processes they start for a mission so an operator pause, cancel or
// interrupt can stop them. The engine wires the InterruptionHandler at startup.

export interface ProcessTracker {
  track(missionId: string, pid: number, toolName: string, tempPaths?: string[]): void;
  untrack(missionId: string): void;
}

let tracker: ProcessTracker | null = null;

export function setProcessTracker(next: ProcessTracker | null): void {
  tracker = next;
}

/** Returns false when nothing is tracking processes (no mission id or no handler). */
export function trackMissionProcess(missionId: string | undefined, pid: number | undefined, toolName: string, tempPaths: string[] = []): boolean {
  if (!tracker || !missionId || !Number.isInteger(pid) || pid! <= 0) return false;
  tracker.track(missionId, pid!, toolName, tempPaths);
  return true;
}

export function untrackMissionProcess(missionId: string | undefined): void {
  if (!tracker || !missionId) return;
  tracker.untrack(missionId);
}
