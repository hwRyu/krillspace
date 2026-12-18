// 폰 알림만 맡는 서비스 워커. PC(main/mobile/push.ts)가 잠가 보낸 글을 브라우저가 풀어 준다. 화면 파일은 건드리지 않는다
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (e) => {
  let n = {}
  try {
    n = e.data.json()
  } catch {
    // 읽지 못해도 알림은 하나 띄운다(브라우저가 요구한다)
  }
  e.waitUntil(self.registration.showNotification(n.title || 'Krillspace', { body: n.body || '', icon: 'icon-192.png', data: { go: n.go || '' }, ...(n.go ? { tag: n.go, renotify: true } : {}) }))
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const go = (e.notification.data && e.notification.data.go) || ''
  e.waitUntil(
    (async () => {
      const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))[0]
      if (!open) return self.clients.openWindow(go ? `./#go=${encodeURIComponent(go)}` : './')
      if (go) open.postMessage({ go })
      return open.focus()
    })(),
  )
})
