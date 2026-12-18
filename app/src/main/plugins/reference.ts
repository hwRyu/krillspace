// 플러그인이 부를 수 있는 앱 명령의 목록. 플러그인 개발 문서의 "부록: 부를 수 있는 명령 전체"를 만드는 데 쓴다(scripts/plugin-ref.ts).
// 손으로 적은 표는 명령이 늘면 뒤처지므로, 실제로 등록된 명령에서 권한·인자 정의·설명을 뽑는다.
// 기본 제공 코드 플러그인(GitHub 등)의 도구는 그 설명서(plugin.json)의 commands에서 스크립트가 직접 읽는다.

import type { CommandRegistry } from '../core/commands'
import { permissionFor } from './manifest'

export interface CommandRef {
  id: string
  /** 부르는 데 필요한 권한. always는 권한 없이 */
  permission: string
  readOnly: boolean
  title: string
  help?: string
  /** 인자 정의(JSON Schema, 넣지 않아도 되는 인자는 required에 없음) */
  schema: Record<string, unknown>
}

/** 앱 자체의 명령 가운데 플러그인이 어떤 권한으로든 부를 수 있는 것 */
export function pluginCommandRef(commands: CommandRegistry): CommandRef[] {
  return commands
    .outsideTools()
    .filter((t) => t.origin === 'app')
    .flatMap((t) => {
      const permission = permissionFor(t)
      if (!permission) return []
      return [{ id: t.id, permission, readOnly: t.readOnly, title: t.title, ...(t.help ? { help: t.help } : {}), schema: commands.schemaOf(t.id) ?? {} }]
    })
    .sort((a, b) => a.id.localeCompare(b.id))
}
