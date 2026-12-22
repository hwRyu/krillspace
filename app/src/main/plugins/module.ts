// 플러그인 모듈의 명령. 모두 화면 전용이다: AI나 다른 플러그인이 플러그인을 설치하거나 권한을 넓히지 못하게 한다.
// 설치는 두 번에 나눈다: 폴더를 OS 창에서 고르면(plugin.inspect) 권한을 보여 주고, 사용자가 누르면(plugin.install) 복사한다.

import { z } from 'zod'
import { AppError } from '../../shared/codes'
import { OAUTH_NAME, type PluginPolicyView, type TrustedPublishers } from '../../shared/plugins'
import type { CommandDef, CommandRegistry } from '../core/commands'
import { PLUGIN_ID } from './manifest'
import type { PluginManager } from './manager'
import type { PluginPolicies } from './policy'
import { fingerprint, KEY_TEXT } from './signature'
import type { DeviceTrust } from './trust'

const id = z.string().regex(PLUGIN_ID)

export interface PluginModuleDeps {
  /** OS 창으로 플러그인 폴더를 고른다. 취소하면 undefined */
  pickFolder(): Promise<string | undefined>
  /** 이 기기에서 믿는 제작자 */
  trust?: DeviceTrust
  /** 워크스페이스의 플러그인 정책(동기화 관리자를 만든 뒤에 생긴다) */
  policies?: () => PluginPolicies | undefined
}

export function registerPlugins(m: PluginManager, commands: CommandRegistry, d: PluginModuleDeps): void {
  const reg = <S extends z.ZodType, R>(def: CommandDef<S, R>) => commands.register({ ...def, uiOnly: true })
  reg({ id: 'plugin.list', title: 'List plugins', module: 'plugin', readOnly: true, args: z.object({}), run: () => m.list() })
  reg({
    id: 'plugin.inspect',
    title: 'Choose plugin folder',
    module: 'plugin',
    readOnly: true,
    args: z.object({}),
    run: async () => {
      const dir = await d.pickFolder()
      return dir ? m.inspect(dir) : null
    },
  })
  reg({
    id: 'plugin.install',
    title: 'Install plugin',
    module: 'plugin',
    readOnly: false,
    // trust: 서명한 제작자를 이 기기에서 믿기로 하고 설치한다(사용자가 설치 창에서 지문을 보고 고른 것)
    args: z.object({ token: z.string().regex(/^[0-9a-f]{24}$/), trust: z.boolean().optional() }),
    run: (a, ctx) => m.install(a.token, a.trust === true, ctx.opId),
  })
  const keyArg = z.string().trim().regex(KEY_TEXT)
  const name = z.string().trim().min(1).max(80)
  reg({
    id: 'plugin.trusted',
    title: 'Trusted plugin publishers',
    module: 'plugin',
    readOnly: true,
    args: z.object({}),
    run: (): TrustedPublishers => ({
      device: (d.trust?.list() ?? []).map((k) => ({ ...k, fp: fingerprint(k.key) })),
      workspaces: (d.policies?.()?.list() ?? []).flatMap((w) => w.pubs.map((p) => ({ ws: w.ws, key: p.key, fp: fingerprint(p.key), name: p.name, ...(p.ids ? { ids: p.ids } : {}) }))),
      available: d.trust?.available() ?? false,
    }),
  })
  reg({
    id: 'plugin.trust',
    title: 'Trust plugin publisher',
    module: 'plugin',
    readOnly: false,
    args: z.object({ key: keyArg, name }),
    run: (a, ctx) => {
      if (!d.trust) throw new AppError('PLUGIN-0038', {})
      d.trust.add(a.key, a.name, ctx.opId)
      m.trustChanged()
    },
  })
  reg({
    id: 'plugin.untrust',
    title: 'Stop trusting plugin publisher',
    module: 'plugin',
    readOnly: false,
    args: z.object({ key: keyArg }),
    run: (a, ctx) => {
      const removed = d.trust?.remove(a.key, ctx.opId) ?? false
      if (removed) m.trustChanged()
      return { removed }
    },
  })
  const wsArg = z.string().min(1).max(80)
  reg({
    id: 'plugin.policy',
    title: 'Workspace plugin policy',
    module: 'plugin',
    readOnly: true,
    quiet: true,
    args: z.object({ ws: wsArg }),
    run: (a): PluginPolicyView => {
      const pol = d.policies?.()
      if (!pol) return { pubs: [], only: false, canEdit: false }
      const p = pol.get(a.ws)
      return { pubs: p.pubs.map((x) => ({ ...x, fp: fingerprint(x.key) })), only: p.only, by: p.byName, at: p.at, canEdit: p.canEdit }
    },
  })
  reg({
    id: 'plugin.setPolicy',
    title: 'Change workspace plugin policy',
    module: 'plugin',
    readOnly: false,
    args: z.object({
      ws: wsArg,
      pubs: z.array(z.object({ key: z.string().max(100), name: z.string().max(100), ids: z.array(z.string().max(40)).max(100).optional() })).max(100),
      only: z.boolean(),
    }),
    run: (a, ctx) => {
      const pol = d.policies?.()
      if (!pol) throw new AppError('PLUGIN-0036', {})
      pol.set(a.ws, { pubs: a.pubs, only: a.only }, ctx.opId)
    },
  })
  reg({ id: 'plugin.remove', title: 'Remove plugin', module: 'plugin', readOnly: false, args: z.object({ id }), run: (a) => m.remove(a.id) })
  reg({ id: 'plugin.enable', title: 'Turn plugin on or off', module: 'plugin', readOnly: false, args: z.object({ id, on: z.boolean() }), run: (a) => m.setEnabled(a.id, a.on) })
  reg({ id: 'plugin.restart', title: 'Restart plugin', module: 'plugin', readOnly: false, args: z.object({ id }), run: (a) => m.restart(a.id) })
  reg({
    id: 'plugin.setWorkspace',
    title: 'Give plugin access to workspace',
    module: 'plugin',
    readOnly: false,
    args: z.object({ id, ws: z.string().min(1).max(80), on: z.boolean() }),
    run: (a) => m.setWorkspace(a.id, a.ws, a.on),
  })
  // 플러그인의 OAuth 연결에 쓸 클라이언트를 사용자가 자기 것으로 바꾼다(설정 화면 위의 "연결 정보"). 비밀 값을 받으므로 화면 전용이고, 값은 돌려주지 않는다
  const oauthName = z.string().regex(OAUTH_NAME)
  reg({
    id: 'plugin.setOauthClient',
    title: 'Set plugin connection info',
    module: 'plugin',
    readOnly: false,
    args: z.object({ id, name: oauthName, clientId: z.string().trim().min(1).max(400), clientSecret: z.string().trim().max(400).optional() }),
    run: (a) => m.setOAuthClient(a.id, a.name, a.clientId, a.clientSecret || undefined),
  })
  reg({
    id: 'plugin.resetOauthClient',
    title: 'Reset plugin connection info',
    module: 'plugin',
    readOnly: false,
    args: z.object({ id, name: oauthName }),
    run: (a) => m.resetOAuthClient(a.id, a.name),
  })
  // 플러그인의 API 키(설명서의 keys)를 사용자가 넣는다. 비밀 값을 받으므로 화면 전용이고, 값은 돌려주지 않는다
  reg({
    id: 'plugin.setKey',
    title: 'Set plugin API key',
    module: 'plugin',
    readOnly: false,
    args: z.object({ id, name: oauthName, token: z.string().trim().min(1).max(2000), user: z.string().trim().min(1).max(200).optional() }),
    run: (a) => m.setApiKey(a.id, a.name, a.token, a.user),
  })
  reg({
    id: 'plugin.resetKey',
    title: 'Remove plugin API key',
    module: 'plugin',
    readOnly: false,
    args: z.object({ id, name: oauthName }),
    run: (a) => m.resetApiKey(a.id, a.name),
  })
  // 업무마다 변수(spec 8): 값은 사용자만 넣는다. 비밀 변수의 값은 화면에도 돌려주지 않는다
  const project = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
  reg({ id: 'plugin.vars', title: 'Read plugin values of a project', module: 'plugin', readOnly: true, args: z.object({ id, project }), run: (a) => m.varsView(a.id, a.project) })
  reg({
    id: 'plugin.setVars',
    title: 'Save plugin values of a project',
    module: 'plugin',
    readOnly: false,
    args: z.object({ id, project, values: z.record(z.string().max(40), z.string().max(2000).nullable()).refine((o) => Object.keys(o).length <= 32) }),
    run: (a) => m.setVars(a.id, a.project, a.values),
  })
  // 웹 읽기(browser: 권한)의 로그인 창 열기와 로그인 지우기. origin은 권한의 출처(https://호스트, 지우기는 https://*.도메인도)
  const origin = z.string().regex(/^https:\/\/(?:\*\.)?[a-z0-9.-]{1,200}(:\d{1,5})?$/)
  reg({ id: 'plugin.webSignIn', title: 'Open a plugin site in the app browser', module: 'plugin', readOnly: true, args: z.object({ id, origin }), run: (a) => m.webSignIn(a.id, a.origin) })
  reg({ id: 'plugin.webSignOut', title: 'Sign out of a plugin site', module: 'plugin', readOnly: false, args: z.object({ id, origin }), run: (a) => m.webSignOut(a.id, a.origin) })
  // 끄거나 지우기 전에: 이 플러그인을 필요로 하는 켜진 플러그인
  reg({ id: 'plugin.dependents', title: 'Plugins that need a plugin', module: 'plugin', readOnly: true, args: z.object({ id }), run: (a) => m.dependents(a.id) })
  // 화면 플러그인의 요청을 앱 화면이 넘긴다. 어느 플러그인의 프레임에서 왔는지는 앱 화면이 프레임으로 가린다
  reg({
    id: 'plugin.call',
    title: 'Run plugin request',
    module: 'plugin',
    readOnly: false,
    quiet: true,
    // project: 업무 자리에 놓인 화면이면 그 업무(앱의 화면이 넣는다. 플러그인 틀은 고치지 못한다)
    args: z.object({ plugin: id, command: z.string().min(1).max(80), args: z.unknown().optional(), project: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional() }),
    // 폰 통로(source mobile)로 온 것은 폰의 플러그인 화면이 부른 것이다(spec 14)
    run: (a, ctx) => m.call(a.plugin, a.command, a.args ?? {}, ctx.opId, a.project, ctx.source === 'mobile' ? 'mobile' : undefined),
  })
}
