import type { AppState, WidgetConfig } from '../../common/types.js'
import type { AccountStore } from '../../services/account-store.js'
import type { QuotaManager } from '../../services/quota-manager.js'

/** 화면 요청(IPC)을 처리하는 모듈들이 함께 쓰는 것. 창을 직접 다루는 일은 main.ts에 남긴다. */
export interface IpcContext {
  preview: boolean
  store: AccountStore
  quota: QuotaManager
  state(): AppState
  /** 바뀐 상태를 열린 창 모두에 알린다(같은 때 여러 번 불러도 한 번). */
  broadcast(): void
  /** 지금 다시 조회하고 끝나면 알린다. 미리보기에서는 조회하지 않는다. */
  refresh(): Promise<void>
  /** 저장된 설정이 prev에서 next로 바뀐 만큼 창·서비스에 적용한다. */
  applyConfigChange(prev: WidgetConfig, next: WidgetConfig): void
  /** 작업 표시줄에 붙어 있으면 카드 수에 맞게 자리를 다시 잡는다. */
  relayoutDock(): void
  /** 카드를 더하거나 빼거나 숨긴 뒤: 사라진 카드의 집중 모드를 끝내고 창 높이를 맞춘다. */
  cardsChanged(): void
}
