// 폰 연결의 명령(설정 > 모바일 화면이 부른다). 화면 전용이라 AI·플러그인은 부르지 못하고, 폰은 gateway가 고른 것만 부르므로 이것들을 부르지 못한다
import { z } from 'zod'
import type { MobileStatus } from '../../shared/api'
import type { CommandRegistry } from '../core/commands'
import type { MobileGateway } from './gateway'

export function registerMobile(gw: MobileGateway, commands: CommandRegistry): void {
  commands.register({
    id: 'mobile.status',
    title: 'Phone connection',
    module: 'mobile',
    readOnly: true,
    uiOnly: true,
    quiet: true,
    args: z.object({}),
    run: (): MobileStatus => gw.status(),
  })
  commands.register({
    id: 'mobile.pair',
    title: 'Connect a phone',
    module: 'mobile',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    run: (_a, ctx) => gw.pair(ctx.opId),
  })
  commands.register({
    id: 'mobile.cancelPair',
    title: 'Cancel connecting a phone',
    module: 'mobile',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    run: () => gw.cancelPair(),
  })
  commands.register({
    id: 'mobile.setVia',
    title: 'Choose how phones connect',
    module: 'mobile',
    readOnly: false,
    uiOnly: true,
    args: z.object({ via: z.enum(['tailscale', 'relay']) }),
    run: (a, ctx) => gw.setVia(a.via, ctx.opId),
  })
  commands.register({
    id: 'mobile.setHttps',
    title: 'Use https on Tailscale',
    module: 'mobile',
    readOnly: false,
    uiOnly: true,
    args: z.object({ on: z.boolean() }),
    run: (a, ctx) => gw.setHttps(a.on, ctx.opId),
  })
  commands.register({
    id: 'mobile.setRelay',
    title: 'Set the relay server',
    module: 'mobile',
    readOnly: false,
    uiOnly: true,
    args: z.object({ url: z.string().max(400), token: z.string().max(512) }),
    run: (a, ctx) => gw.setRelay(a.url, a.token, ctx.opId),
  })
  commands.register({
    id: 'mobile.clearRelay',
    title: 'Remove the relay server',
    module: 'mobile',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    run: (_a, ctx) => gw.clearRelay(ctx.opId),
  })
  commands.register({
    id: 'mobile.removeDevice',
    title: 'Disconnect a phone',
    module: 'mobile',
    readOnly: false,
    uiOnly: true,
    args: z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) }),
    run: (a, ctx) => gw.removeDevice(a.id, ctx.opId),
  })
}
