// Shared holder for the running FleetSupervisor instance.
// The tool dispatcher needs to reach it (FLEET_FEEDBACK), but the supervisor
// is created in index.ts next to the IPC pipe; a direct import would create a
// dependency cycle, so the engine registers its instance here at start-up.

import type { FleetSupervisor } from "./fleet_supervisor.js";

let instance: FleetSupervisor | null = null;

export const fleetSupervisorRef = {
  set(supervisor: FleetSupervisor): void {
    instance = supervisor;
  },
  get(): FleetSupervisor | null {
    return instance;
  },
};
