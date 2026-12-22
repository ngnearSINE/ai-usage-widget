import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS } from '../common/ipc-events.js'
import type { AccountConfig, AppState, WidgetConfig, MenuItemSpec, FolderInspection } from '../common/types.js'
import type { CostReport } from '../common/cost.js'

export const api = {
  getState: (): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.GET_STATE),
  updateConfig: (patch: Partial<WidgetConfig>): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CONFIG, patch),
  refreshQuota: (): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.REFRESH_QUOTA),
  addCustomAccount: (account: Partial<AccountConfig>): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.ADD_CUSTOM_ACCOUNT, account),
  restoreDetectedApp: (app: any): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.RESTORE_DETECTED_APP, app),
  resetDefaultAccounts: (): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.RESET_DEFAULT_ACCOUNTS),
  toggleAccount: (id: string, enabled: boolean): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.TOGGLE_ACCOUNT, id, enabled),
  removeAccount: (id: string): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.REMOVE_ACCOUNT, id),
  undoRemoveAccount: (id: string): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.UNDO_REMOVE_ACCOUNT, id),
  reorderAccount: (id: string, direction: 'up' | 'down'): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.REORDER_ACCOUNT, id, direction),
  moveAccount: (id: string, beforeId: string | null): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.MOVE_ACCOUNT, id, beforeId),
  hideAccount: (id: string, hidden: boolean): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.HIDE_ACCOUNT, id, hidden),
  setAccountDisplay: (id: string, patch: { showScoped?: boolean; hiddenInDock?: boolean; barColor?: string; launchCli?: string; launchApp?: string; launchCwd?: string }): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.ACCOUNT_DISPLAY, id, patch),
  renameAccount: (id: string, name: string): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.RENAME_ACCOUNT, id, name),
  beginInteraction: (kind: string, origin?: {x:number;y:number}): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.BEGIN_INTERACTION, kind, origin),
  endInteraction: (point?: {x:number;y:number}): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.END_INTERACTION, point),
  moveInteraction: (point: {x:number;y:number}): void => ipcRenderer.send(IPC_CHANNELS.MOVE_INTERACTION, point),
  hideWidget: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.HIDE_WIDGET),
  hidePopup: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.HIDE_POPUP),
  unlockPopup: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.UNLOCK_POPUP),
  resizeWidget: (width: number, height: number): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.RESIZE_WIDGET, width, height),
  openSettings: (tab?: 'design' | 'display' | 'services' | 'alerts' | 'convenience' | 'accounts' | 'general' | 'api' | 'last'): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.OPEN_SETTINGS, tab),
  windowControl: (action: 'minimize' | 'maximize' | 'close'): void => ipcRenderer.send(IPC_CHANNELS.WINDOW_CONTROL, action),
  showTip: (text: string, rect: { x: number; y: number; width: number; height: number }): void => ipcRenderer.send(IPC_CHANNELS.TIP_SHOW, text, rect),
  hideTip: (): void => ipcRenderer.send(IPC_CHANNELS.TIP_HIDE),
  testNotification: (): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.TEST_NOTIFICATION),
  setTrayImage: (dataUrl: string | null, tooltip: string): void => ipcRenderer.send(IPC_CHANNELS.SET_TRAY_IMAGE, dataUrl, tooltip),
  getHistory: (id: string, from: number, to: number, max: number): Promise<Array<[number, number | null, number | null]>> => ipcRenderer.invoke(IPC_CHANNELS.GET_HISTORY, id, from, to, max),
  onStatsFocus: (callback: (id: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, id: string) => callback(id)
    ipcRenderer.on(IPC_CHANNELS.OPEN_STATS, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.OPEN_STATS, handler)
  },
  onSettingsTab: (callback: (tab: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, tab: string) => callback(tab)
    ipcRenderer.on(IPC_CHANNELS.SETTINGS_TAB, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.SETTINGS_TAB, handler)
  },
  checkUpdate: (): Promise<AppState> => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CHECK),
  installUpdate: (): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_INSTALL),
  showCardMenu: (id: string, at?: { x: number; y: number }): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.CARD_MENU, id, at),
  popupMenu: (items: MenuItemSpec[], at: { x: number; y: number }): Promise<string | null> => ipcRenderer.invoke(IPC_CHANNELS.POPUP_MENU, items, at),
  exportSettings: (): Promise<{ ok: boolean; message?: string }> => ipcRenderer.invoke(IPC_CHANNELS.EXPORT_SETTINGS),
  importSettings: (): Promise<{ ok: boolean; message?: string }> => ipcRenderer.invoke(IPC_CHANNELS.IMPORT_SETTINGS),
  quitApp: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.QUIT_APP),
  openAbout: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.OPEN_ABOUT),
  openStats: (id?: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.OPEN_STATS, id),
  getDaily: (): Promise<Record<string, Record<string, number>>> => ipcRenderer.invoke(IPC_CHANNELS.GET_DAILY),
  getCosts: (): Promise<CostReport> => ipcRenderer.invoke(IPC_CHANNELS.GET_COSTS),
  openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.OPEN_EXTERNAL, url),
  setWebPassword: (password: string | null): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.SET_WEB_PASSWORD, password),
  openWeb: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.OPEN_WEB),
  pickFolder: (title?: string): Promise<string | null> => ipcRenderer.invoke(IPC_CHANNELS.PICK_FOLDER, title),
  addHomeAccount: (provider: 'codex' | 'xai' | 'claude', homeDir: string, name: string): Promise<{ ok: boolean; message?: string; state?: AppState }> => ipcRenderer.invoke(IPC_CHANNELS.ADD_HOME_ACCOUNT, provider, homeDir, name),
  inspectFolder: (dir: string): Promise<FolderInspection> => ipcRenderer.invoke(IPC_CHANNELS.INSPECT_FOLDER, dir),
  addProfileFolder: (dir: string): Promise<{ ok: boolean; message?: string; state?: AppState }> => ipcRenderer.invoke(IPC_CHANNELS.ADD_PROFILE_FOLDER, dir),
  removeProfileFolder: (dir: string): Promise<AppState | null> => ipcRenderer.invoke(IPC_CHANNELS.REMOVE_PROFILE_FOLDER, dir),
  excludeProfile: (dir: string, excluded: boolean): Promise<AppState | null> => ipcRenderer.invoke(IPC_CHANNELS.EXCLUDE_PROFILE, dir, excluded),
  deepScanProfiles: (): Promise<{ ok: boolean; message?: string; state?: AppState }> => ipcRenderer.invoke(IPC_CHANNELS.DEEP_SCAN_PROFILES),
  sizePreset: (n: number): Promise<string | null> => ipcRenderer.invoke(IPC_CHANNELS.SIZE_PRESET, n),
  setFocus: (id: string | null): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.SET_FOCUS, id),
  openServiceTool: (kind: 'cli' | 'app', id: string): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.OPEN_SERVICE_TOOL, kind, id),
  pickFile: (kind: 'cli' | 'app'): Promise<string | null> => ipcRenderer.invoke(IPC_CHANNELS.PICK_FILE, kind),
  openGuide: (): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.OPEN_GUIDE),
  detectLocalApps: (): Promise<any[]> => ipcRenderer.invoke(IPC_CHANNELS.DETECT_LOCAL_APPS),
  popupReady: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.POPUP_READY),
  onPopupOpened: (callback: (state: AppState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AppState) => callback(state)
    ipcRenderer.on(IPC_CHANNELS.POPUP_OPENED, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.POPUP_OPENED, handler)
  },
  /** 트레이 더블 클릭: 위젯 창 전체를 한 번 반짝여 위치를 알린다. */
  onLocate: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on(IPC_CHANNELS.LOCATE_WIDGET, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.LOCATE_WIDGET, handler)
  },
  onStateChange: (callback: (state: AppState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AppState) => callback(state)
    ipcRenderer.on(IPC_CHANNELS.STATE_CHANGED, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.STATE_CHANGED, handler)
  }
}

contextBridge.exposeInMainWorld('api', api)

declare global {
  interface Window {
    api: typeof api
  }
}
