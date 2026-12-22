import type { AppState } from '../common/types.js'

/** 개발 서버(Vite) 주소를 브라우저로 바로 열었을 때 쓰는 가짜 API. 배포판에는 들어가지 않는다. */
export function installMockApi() {
  let mockState: AppState = {
    config: {
      theme: '1b',
      iconStyle: 'color',
      alignment: 'right',
      offsetPx: 20,
      verticalOffsetPx: 0,
      refreshIntervalSec: 60,
      opacity: 70,
      useAcrylic: true,
      showWeeklyLimit: true,
      colorByUsage: true,
      showCardBackground: false,
      placementMode: 'floating', uiVersion: 2, appearance: 'light', barStyle: 'silk', accentColor: '#8cbbff', motion: 'subtle', hideDisconnected: true
    },
    accounts: [
      { id: 'local-antigravity', name: 'Google Antigravity', provider: 'antigravity', enabled: true },
      { id: 'local-claude-code', name: 'Claude Code', provider: 'claude', enabled: true },
      { id: 'local-codex', name: 'Codex CLI', provider: 'codex', enabled: true }
    ],
    usages: [
      {
        id: 'local-antigravity',
        name: 'Antigravity (Local IDE)',
        provider: 'antigravity',
        iconLetter: 'A',
        brandColor: '#2563EB',
        status: 'ready',
        primaryQuota: { remainingFraction: 0.63, percentLeft: 63, percentUsed: 37, resetCountdown: '3h 28m' },
        weeklyQuota: { remainingFraction: 0.88, percentLeft: 88, percentUsed: 12, resetCountdown: '5d 14h' },
        updatedAt: new Date().toISOString()
      },
      {
        id: 'local-claude-code',
        name: 'Claude Code',
        provider: 'claude',
        iconLetter: 'C',
        brandColor: '#D97757',
        status: 'ready',
        primaryQuota: { remainingFraction: 0.32, percentLeft: 32, percentUsed: 68, resetCountdown: '2h 41m' },
        weeklyQuota: { remainingFraction: 0.58, percentLeft: 58, percentUsed: 42, resetCountdown: '3d 9h' },
        updatedAt: new Date().toISOString()
      },
      {
        id: 'local-codex',
        name: 'Codex CLI',
        provider: 'codex',
        iconLetter: 'X',
        brandColor: '#6366F1',
        status: 'ready',
        primaryQuota: { remainingFraction: 0.46, percentLeft: 46, percentUsed: 54, resetCountdown: '1h 50m' },
        weeklyQuota: { remainingFraction: 0.62, percentLeft: 62, percentUsed: 38, resetCountdown: '4d 20h' },
        updatedAt: new Date().toISOString()
      }
    ],
    isRefreshing: false,
    lastRefreshedAt: new Date().toISOString()
  }

  const listeners: ((s: AppState) => void)[] = []
  ;(window as any).api = {
    getState: async () => mockState,
    updateConfig: async (patch: any) => {
      mockState = { ...mockState, config: { ...mockState.config, ...patch } }
      listeners.forEach((fn) => fn(mockState))
      return mockState
    },
    refreshQuota: async () => mockState,
    addCustomAccount: async () => mockState,
    restoreDetectedApp: async (app: any) => {
      if (!mockState.accounts.some(a => a.id === app.id)) {
        mockState.accounts.push({ id: app.id, name: app.name, provider: app.provider, enabled: true })
      }
      listeners.forEach((fn) => fn(mockState))
      return mockState
    },
    resetDefaultAccounts: async () => {
      mockState.accounts = [
        { id: 'local-antigravity', name: 'Google Antigravity', provider: 'antigravity', enabled: true },
        { id: 'local-claude-code', name: 'Claude Code', provider: 'claude', enabled: true },
        { id: 'local-codex', name: 'Codex CLI', provider: 'codex', enabled: true }
      ]
      listeners.forEach((fn) => fn(mockState))
      return mockState
    },
    toggleAccount: async () => mockState,
    hideAccount: async (id: string, hidden: boolean) => {
      mockState.accounts = mockState.accounts.map(a => a.id === id ? {...a,hidden} : a)
      listeners.forEach(fn => fn(mockState)); return mockState
    },
    moveAccount: async (id: string, beforeId: string | null) => {
      const moving = mockState.accounts.find(a => a.id === id)!
      mockState.accounts = mockState.accounts.filter(a => a.id !== id)
      mockState.accounts.splice(beforeId ? mockState.accounts.findIndex(a => a.id === beforeId) : mockState.accounts.length,0,moving)
      listeners.forEach(fn => fn(mockState)); return mockState
    },
    beginInteraction: async () => {},
    endInteraction: async () => {},
    moveInteraction: () => {},
    hideWidget: async () => {},
    removeAccount: async (id: string) => {
      mockState.accounts = mockState.accounts.filter(a => a.id !== id)
      listeners.forEach((fn) => fn(mockState))
      return mockState
    },
    reorderAccount: async (id: string, direction: 'up' | 'down') => {
      const idx = mockState.accounts.findIndex(a => a.id === id)
      if (idx >= 0) {
        const targetIdx = direction === 'up' ? idx - 1 : idx + 1
        if (targetIdx >= 0 && targetIdx < mockState.accounts.length) {
          const temp = mockState.accounts[idx]
          mockState.accounts[idx] = mockState.accounts[targetIdx]
          mockState.accounts[targetIdx] = temp
        }
      }
      // usages 순서도 계정 순서와 일치하도록 동기화
      const sortedUsages: any[] = []
      for (const acc of mockState.accounts) {
        const u = mockState.usages.find(item => item.id === acc.id || item.name.toLowerCase().includes(acc.name.toLowerCase().split(' ')[0]))
        if (u) sortedUsages.push(u)
      }
      mockState.usages = sortedUsages
      listeners.forEach((fn) => fn(mockState))
      return mockState
    },
    hidePopup: () => console.log('[MockAPI] hidePopup'),
    unlockPopup: () => console.log('[MockAPI] unlockPopup'),
    resizeWidget: (w: number, h: number) => console.log(`[MockAPI] resizeWidget: ${w}x${h}`),
    openSettings: () => console.log('[MockAPI] openSettings'),
    detectLocalApps: async () => [
      { id: 'local-antigravity', name: 'Google Antigravity', provider: 'antigravity', running: true, installed: true, brandColor: '#2563EB' },
      { id: 'local-claude-code', name: 'Claude Code', provider: 'claude', running: true, installed: true, brandColor: '#D97757' },
      { id: 'local-codex', name: 'Codex CLI', provider: 'codex', running: false, installed: true, brandColor: '#6366F1' }
    ],
    popupReady: () => {},
    onPopupOpened: () => {},
    onLocate: () => {},
    onStateChange: (fn: (s: AppState) => void) => {
      listeners.push(fn)
    }
  }
}
