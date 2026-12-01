import { useSyncExternalStore } from 'react'
import { registerSW } from 'virtual:pwa-register'

/**
 * 새 버전 받기. 홈 화면에 추가한 앱은 닫지 않고 오래 켜 두는 일이 많아, 배포해도 예전 화면에 머문다.
 * - 15분마다, 그리고 앱으로 돌아올 때마다 새 버전이 있는지 확인한다.
 * - 새 버전이 준비되면: 앱이 뒤에 있었으면 돌아오는 순간 새로고침하고,
 *   보고 있는 중이면 아래에 '새 버전' 띠를 띄워 사용자가 누를 때 바꾼다 (쓰던 내용이 사라지지 않게).
 * 여행 데이터는 기기(localStorage)와 Drive에 저장돼 있어 새로고침해도 그대로다.
 */
let ready = false
let whenHidden = false
const subs = new Set<() => void>()
const set = (v: boolean) => { ready = v; subs.forEach((l) => l()) }
export const useUpdateReady = () => useSyncExternalStore((l) => { subs.add(l); return () => subs.delete(l) }, () => ready)
/**
 * 앱 파일을 새로 받는다: 오프라인 캐시와 서비스 워커를 지우고 다시 연다.
 * 여행 데이터(localStorage)와 Drive는 건드리지 않는다. 예전 버전에 갇힌 사파리에서 쓴다.
 */
export async function reinstall() {
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) ?? []
    await Promise.all(regs.map((r) => r.unregister()))
    if ('caches' in window) await Promise.all((await caches.keys()).map((k) => caches.delete(k)))
  } catch { /* 지우지 못해도 다시 연다 */ }
  location.replace(`${location.pathname}?v=${Date.now()}${location.hash}`)
}
/** 서버의 배포 버전과 다르면 (예전 버전을 쓰는 중) 서비스 워커를 거치지 않고 새로 받는다 */
let stale = false
export const applyUpdate = () => (stale ? reinstall() : location.reload())
async function checkVersion() {
  if (import.meta.env.DEV || navigator.onLine === false) return
  try {
    const v = ((await (await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })).json()) as { version?: string }).version
    if (v && v !== __APP_VERSION__ && !ready) { stale = true; if (document.visibilityState === 'hidden') whenHidden = true; else set(true) }
  } catch { /* 오프라인 등 */ }
}

export function startUpdates() {
  setTimeout(() => void checkVersion(), 4000)
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return
  registerSW({
    immediate: true,
    // 새 버전이 켜졌다 (autoUpdate: 새 서비스 워커가 이미 자리를 잡았다)
    onNeedReload() {
      if (document.visibilityState === 'hidden') whenHidden = true
      else set(true)
    },
    onRegisteredSW(_url, reg) {
      if (!reg) return
      const check = () => { if (navigator.onLine !== false) reg.update().catch(() => undefined); void checkVersion() }
      setInterval(check, 15 * 60_000)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') { if (ready) whenHidden = true; return }
        // 뒤에 있는 동안 새 버전이 준비됐으면 돌아오는 순간 바꾼다
        if (whenHidden) { void applyUpdate(); return }
        check()
      })
    },
  })
}
