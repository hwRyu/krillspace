// 고정한 파일·노트·공유 노트·채널. 메인의 pins.json(이 기기에만)을 읽고, pins.changed 이벤트로 다시 읽는다.
import { useCallback, useEffect, useState } from 'react'
import { bridge, cmd } from './api'

export interface Pins {
  /** 고정한 순서 */
  links: string[]
  has(link: string): boolean
  /** 고정하거나 푼다. 실패는 부르는 쪽이 알린다 */
  set(link: string, on: boolean): Promise<void>
}

export function usePins(): Pins {
  const [links, setLinks] = useState<string[]>([])
  useEffect(() => {
    let live = true
    const load = () =>
      void cmd('pin.list', {}).then(
        (l) => live && setLinks(l),
        () => live && setLinks([]), // 읽지 못하면 고정 없이 그린다. 메인이 실패를 기록한다
      )
    load()
    const off = bridge.onEvent((e) => e.name === 'pins.changed' && load())
    return () => {
      live = false
      off()
    }
  }, [])
  const set = useCallback(async (link: string, on: boolean) => {
    setLinks(await cmd('pin.set', { link, on }))
  }, [])
  return { links, has: (l) => links.includes(l), set }
}

/** 링크의 지금 이름(없어진 것은 exists가 false). 한 번 읽은 것은 링크가 바뀔 때까지 다시 읽지 않는다 */
export function useLinkTitles(links: string[]): Map<string, { title: string; exists: boolean }> {
  const [titles, setTitles] = useState(new Map<string, { title: string; exists: boolean }>())
  const key = links.join('\n')
  useEffect(() => {
    let live = true
    void Promise.all(
      links.map((link) =>
        cmd('link.resolve', { link }).then(
          (r) => [link, { title: r.title, exists: r.exists }] as const,
          () => [link, { title: '', exists: false }] as const,
        ),
      ),
    ).then((rows) => live && setTitles(new Map(rows)))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return titles
}
