// 사용자 신원: 복구 키. 처음 실행할 때 만들어 사용자가 따로 보관한다.
// 기기에는 공개 키와, 복구 키가 이 기기를 사용자에 묶은 서명만 남긴다. 복구 키 자체는 디스크에 쓰지 않는다.
// 만든 복구 키는 사용자가 보관을 확인할 때까지 메모리에만 있다. 확인 전에 앱을 끄면 다음에 새로 만든다.
// 복구 키를 잃어버렸으면 새로 만들 수 있다(renew). 사용자 ID와 백업 잠금 키가 바뀐다.
// 이미 들어간 워크스페이스는 이 기기 키로 멤버이므로 그대로 쓴다. 옛 키로 만든 백업은 옛 키로만 열린다.
// 복구 키와 그 일부는 로그에 넣지 않는다.

import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { IdentityStatus } from '../../shared/api'
import { AppError } from '../../shared/codes'
import { eq, short } from '../format/crypto'
import { bindInput } from '../format/members'
import { formatRecoveryKey, lastGroup, parseRecoveryKey, recoveryIdentity } from '../format/recovery'
import type { CommandRegistry } from './commands'
import type { DeviceKey } from './device'
import type { ModuleLogger } from './log'
import { JsonFile } from './store'

interface IdentityFile {
  v: 1
  /** 사용자 ID: 복구 키의 공개 키 */
  recoveryPub: string
  /** 백업을 암호화할 공개 키. 여는 키는 복구 키에서만 나온다 */
  backupPub: string
  /** 복구 키가 이 기기 키를 사용자에 묶은 서명. 워크스페이스에 등록할 때 그대로 싣는다 */
  bind: string
  /** 묶인 기기 키 */
  devicePub: string
  createdAt: string
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const un64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'))

export class Identity {
  private readonly file: JsonFile<IdentityFile | null>
  private saved: IdentityFile | null
  private pending?: { seed: Uint8Array; key: string; renew: boolean }

  constructor(
    path: string,
    private readonly device: DeviceKey,
    private readonly log: ModuleLogger,
  ) {
    this.file = new JsonFile<IdentityFile | null>(path, () => null, log)
    this.saved = this.file.read()
  }

  status(): IdentityStatus {
    if (!this.saved) return { state: this.pending ? 'pending' : 'none' }
    // 기기 키를 새로 만들었으면 옛 묶기 서명은 쓸 수 없다. 복구 키로 다시 묶어야 한다
    const bound = eq(un64(this.saved.devicePub), this.device.publicKey)
    return { state: bound ? 'ready' : 'rebind', user: short(un64(this.saved.recoveryPub)), createdAt: this.saved.createdAt }
  }

  /** 복구 키를 만든다. 확인하기 전에 다시 부르면 같은 키를 돌려준다.
   *  renew: 이미 있는 복구 키를 잃어버려 새로 만든다. 확인해야 바뀐다 */
  begin(renew = false): { key: string } {
    if (this.saved && !renew) throw new AppError('CRYPTO-0007')
    if (this.pending && this.pending.renew !== (renew && !!this.saved)) this.cancel()
    if (!this.pending) {
      const seed = new Uint8Array(randomBytes(32))
      this.pending = { seed, key: formatRecoveryKey(seed), renew: renew && !!this.saved }
    }
    return { key: this.pending.key }
  }

  /** 사용자가 보관한 키의 마지막 묶음을 다시 적어 확인한다 */
  confirm(check: string): IdentityStatus {
    if (!this.pending) throw new AppError('CRYPTO-0006')
    if (check.trim().toUpperCase() !== lastGroup(this.pending.key)) throw new AppError('CRYPTO-0004')
    const before = this.saved && this.status().user
    const renew = this.pending.renew
    this.bind(this.pending.seed, renew)
    this.pending.seed.fill(0)
    this.pending = undefined
    if (renew) this.log.info('identity.renewed', { user: this.status().user, before })
    else this.log.info('identity.created', { user: this.status().user })
    return this.status()
  }

  cancel(): void {
    this.pending?.seed.fill(0)
    this.pending = undefined
  }

  /** 가지고 있던 복구 키로 이 기기를 묶는다(새 기기, 기기 키를 새로 만든 뒤) */
  restore(keyText: string): IdentityStatus {
    const seed = parseRecoveryKey(keyText)
    const id = recoveryIdentity(seed)
    if (this.saved && !eq(un64(this.saved.recoveryPub), id.publicKey)) throw new AppError('CRYPTO-0005')
    this.bind(seed)
    seed.fill(0)
    this.cancel()
    this.log.info('identity.restored', { user: this.status().user })
    return this.status()
  }

  private bind(seed: Uint8Array, renew = false) {
    const id = recoveryIdentity(seed)
    this.saved = {
      v: 1,
      recoveryPub: b64(id.publicKey),
      backupPub: b64(id.backupPublicKey),
      bind: b64(id.signer.sign(bindInput(this.device.publicKey))),
      devicePub: b64(this.device.publicKey),
      createdAt: (!renew && this.saved?.createdAt) || new Date().toISOString(),
    }
    this.file.write(this.saved)
  }

  /** 등록 기록에 실을 것. 묶이지 않았으면 없다 */
  binding(): { user: Uint8Array; backup: Uint8Array; bind: Uint8Array } | undefined {
    if (!this.saved || this.status().state !== 'ready') return undefined
    return { user: un64(this.saved.recoveryPub), backup: un64(this.saved.backupPub), bind: un64(this.saved.bind) }
  }
}

export function registerIdentity(commands: CommandRegistry, identity: () => Identity) {
  const none = z.object({})
  commands.register({ id: 'identity.status', title: 'Recovery key status', module: 'identity', readOnly: true, args: none, run: () => identity().status() })
  // 복구 키가 오가는 명령은 화면에서만 부를 수 있다. AI(MCP)와 다른 모듈에는 열지 않는다
  commands.register({
    id: 'identity.begin',
    title: 'Create recovery key',
    module: 'identity',
    readOnly: false,
    uiOnly: true,
    args: z.object({ renew: z.boolean().optional() }),
    run: (a) => identity().begin(a.renew === true),
  })
  commands.register({
    id: 'identity.confirm',
    title: 'Confirm recovery key is saved',
    module: 'identity',
    readOnly: false,
    uiOnly: true,
    args: z.object({ check: z.string().max(16) }),
    run: (a) => identity().confirm(a.check),
  })
  commands.register({ id: 'identity.cancel', title: 'Cancel recovery key creation', module: 'identity', readOnly: false, uiOnly: true, args: none, run: () => identity().cancel() })
  commands.register({
    id: 'identity.restore',
    title: 'Link device with recovery key',
    module: 'identity',
    readOnly: false,
    uiOnly: true,
    args: z.object({ key: z.string().max(200) }),
    run: (a) => identity().restore(a.key),
  })
}
