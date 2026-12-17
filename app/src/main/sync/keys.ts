// 이 기기가 가진 내용 암호화 키: 워크스페이스 키와 비공개 채널 키를 세대별로 둔다.
//
// 키는 두 길로 온다. 어느 쪽이든 관리 기록에 적힌 견줌값(keyId)과 맞는 것만 넣는다(Workspace가 확인한다).
//   - 키 교체 기록(rekey)에 이 기기 앞으로 감싸 실린 것
//   - 키를 가진 다른 멤버 기기가 연결 중에 이 기기 앞으로 감싸 건넨 것(나중에 등록한 기기)
// 보관은 workspaces/<워크스페이스 ID>/keys.json. 이 기기의 저장용 키로 잠근다(local.ts).
// 키는 로그와 오류에 넣지 않는다(세대 번호와 개수만).

import type { ModuleLogger } from '../core/log'
import { SealedJson, type LocalBox } from './local'

/** 워크스페이스 키의 자리 이름. 채널 키는 채널 ID(hex) */
export const WS_KEYS = 'ws'

interface KeyFile {
  v: 1
  /** 자리 → 세대 → 키(base64) */
  keys: Record<string, Record<string, string>>
}

export class KeyRing {
  private readonly file: SealedJson<KeyFile>
  private readonly keys = new Map<string, Map<number, Uint8Array>>()

  constructor(path: string, box: LocalBox, place: string, log: ModuleLogger) {
    this.file = new SealedJson<KeyFile>(path, box, place, log)
  }

  load(): void {
    const f = this.file.read()
    for (const [scope, epochs] of Object.entries(f?.keys ?? {})) {
      const m = new Map<number, Uint8Array>()
      for (const [e, k] of Object.entries(epochs)) m.set(Number(e), new Uint8Array(Buffer.from(k, 'base64')))
      this.keys.set(scope, m)
    }
  }

  get(scope: string, epoch: number): Uint8Array | undefined {
    return this.keys.get(scope)?.get(epoch)
  }

  /** 가진 세대(오름차순) */
  epochs(scope: string): number[] {
    return [...(this.keys.get(scope)?.keys() ?? [])].sort((a, b) => a - b)
  }

  /** 키를 넣고 디스크에 내린다. 이미 있으면 그대로 둔다 */
  learn(scope: string, epoch: number, key: Uint8Array): boolean {
    let m = this.keys.get(scope)
    if (!m) this.keys.set(scope, (m = new Map()))
    if (m.has(epoch)) return false
    m.set(epoch, key)
    this.save()
    return true
  }

  private save(): void {
    const keys: KeyFile['keys'] = {}
    for (const [scope, m] of this.keys) keys[scope] = Object.fromEntries([...m].map(([e, k]) => [String(e), Buffer.from(k).toString('base64')]))
    this.file.write({ v: 1, keys })
  }
}
