/** What this computer can carry, as the config answer sends it. A value that could not be read is absent, never 0. */
export interface MachineCapacityStatus {
  memoryGb?: number;
  cpus?: number;
  diskFreeGb?: number;
  botsAtOnce?: number;
}
