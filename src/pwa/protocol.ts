export const readShellStatus = 'WORDFLOW_SHELL_STATUS';
export const activateUpdate = 'WORDFLOW_ACTIVATE_UPDATE';

export interface ShellStatus {
  build: string;
  ready: boolean;
}
