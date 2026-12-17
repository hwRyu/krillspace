// 한국어 사전 모음. 영역마다 파일을 나눠 두고 여기서 합친다(같은 키가 두 파일에서 다른 값이면 시험이 알림)
import { codes, shared } from './codes'
import { main } from './main'
import { panels } from './panels'
import { plugins } from './plugins'
import { ui } from './ui'

export const KO_PARTS: Readonly<Record<string, Readonly<Record<string, string>>>> = { main, ui, panels, plugins, shared }
export const KO: Readonly<Record<string, string>> = Object.assign({}, shared, plugins, main, panels, ui)
export const KO_CODES: Readonly<Record<string, string>> = codes
