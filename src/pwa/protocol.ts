export const readShellStatus = 'WORDFLOW_SHELL_STATUS';
export const activateUpdate = 'WORDFLOW_ACTIVATE_UPDATE';
export const requestDataCutover = 'WORDFLOW_DATA_CUTOVER';
export type DataCutoverStatus = 'ready' | 'waiting' | 'unavailable';

export interface ShellStatus {
  /** Build that can actually launch offline through this worker. */
  build: string;
  ready: boolean;
  targetBuild: string;
  targetReady: boolean;
}
