// 다른 탭·설정 한 칸으로 바로 가기. 안내 글("설정 > 플러그인에서 켜세요")만 두지 않고 그 옆에 가는 단추(GoLink)를 둔다.
// 깊은 화면은 이 함수로 App(설정 창·탭)과 작업 탭의 업무 칸(ProjectPage)에 부탁한다.
import { t } from '../../shared/i18n'
import { Icon } from './Icon'

export type SettingsPlace = 'general' | 'ai' | 'connectors' | 'plugins'
export type TabPlace = 'work' | 'notes' | 'files' | 'chat' | 'calendar'

/** 설정 창을 그 칸으로 연다(App이 받는다). connectors는 MCP 서버 */
export const openSettings = (place: SettingsPlace) => window.dispatchEvent(new CustomEvent('krillspace:open-settings', { detail: place }))
/** 왼쪽 메뉴의 탭으로 간다(App이 받는다) */
export const goTab = (tab: TabPlace) => window.dispatchEvent(new CustomEvent('krillspace:go-tab', { detail: tab }))
/** 작업 탭의 지금 업무 칸을 펼친다(지침과 AI 설정: 업무 전용 MCP 서버 등). ProjectPage가 받는다 */
export const openProjectPanel = () => (goTab('work'), window.dispatchEvent(new CustomEvent('krillspace:open-project-panel')))
/** 지금 업무의 업무 설정 창(이름·폴더·모델·프롬프트 등)을 연다. ProjectPage가 받는다 */
export const openProjectSettings = () => (goTab('work'), window.dispatchEvent(new CustomEvent('krillspace:open-project-settings')))

/** 안내 글 옆의 작은 바로 가기 단추 */
export function GoLink({ label, onClick, testid }: { label: string; onClick(): void; testid?: string }) {
  return (
    <button
      type="button"
      className="go-link"
      data-testid={testid ?? 'go-link'}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
    >
      {label}
      <Icon name="chevronRight" />
    </button>
  )
}

export const GO_PLUGINS = () => t('Open Settings > Plugins')
export const GO_MCP = () => t('Open Settings > MCP servers')
