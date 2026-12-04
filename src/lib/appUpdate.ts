import { useSyncExternalStore } from 'react'
import { registerSW } from 'virtual:pwa-register'

/**
 * 새 버전 받기. 홈 화면에 추가한 앱은 닫지 않고 오래 켜 두는 일이 많아, 배포해도 예전 화면에 머문다.
 *
 * 기본 길 (서비스 워커): 새 버전 파일을 뒤에서 모두 받은 다음에야 '새 버전' 띠를 띄운다.
 *   그래서 '지금 업데이트'는 이미 기기에 받아 둔 파일로 다시 여는 것이라 인터넷이 느려도 바로 된다.
 *   앱이 뒤에 있는 동안 준비됐으면 돌아오는 순간 바꾼다.
 * 비상 길 (예전 버전에 갇힌 사파리 등): 서버 버전(/version.json)과 다른데 서비스 워커가 몇 분이 지나도
 *   새 버전을 준비하지 못하면 띠를 띄우고, 누르면 새 파일을 '먼저 모두 받은 뒤' 예전 파일을 지우고 다시 연다.
 *   받다가 끊기면 아무것도 지우지 않고 지금 버전을 그대로 쓴다 (오프라인에서도 열리게).
 * 여행 데이터(localStorage)와 Drive는 어느 길에서도 건드리지 않는다.
 */
type State = { ready: boolean; busy: boolean; failed: boolean }
let state: State = { ready: false, busy: false, failed: false }
const subs = new Set<() => void>()
const set = (p: Partial<State>) => { state = { ...state, ...p }; subs.forEach((l) => l()) }
export const useUpdateState = () => useSyncExternalStore((l) => { subs.add(l); return () => subs.delete(l) }, () => state)

/** 서비스 워커가 새 버전을 받아 자리 잡았다 (다시 열기만 하면 된다) */
let viaSW = false
/** 앱이 뒤에 있는 동안 새 버전이 준비됐다 */
let whenHidden = false
let reg: ServiceWorkerRegistration | undefined
let fallbackTimer: ReturnType<typeof setTimeout> | undefined

/**
 * 새 앱 파일을 먼저 모두 받은 뒤, 예전 오프라인 캐시와 서비스 워커를 지우고 다시 연다.
 * 받지 못하면(느린·끊긴 인터넷, 90초 넘김) 아무것도 지우지 않고 false.
 */
export async function reinstall(): Promise<boolean> {
  if (navigator.onLine === false) return false
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 90_000)
  try {
    const html = await (await fetch(`/index.html?t=${Date.now()}`, { cache: 'no-store', signal: ctrl.signal })).text()
    const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]))]
    if (!assets.length) return false
    // 브라우저 HTTP 캐시에 받아 둔다: 다시 열 때 여기서 꺼내 쓴다
    await Promise.all(assets.map(async (a) => { const r = await fetch(a, { cache: 'reload', signal: ctrl.signal }); if (!r.ok) throw new Error(a); await r.blob() }))
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) ?? []
    await Promise.all(regs.map((r) => r.unregister()))
    if ('caches' in window) await Promise.all((await caches.keys()).map((k) => caches.delete(k)))
  } catch { /* 지우지 못해도 다시 연다 */ }
  location.replace(`${location.pathname}?v=${Date.now()}${location.hash}`)
  return true
}

/** '지금 업데이트': 서비스 워커가 준비했으면 바로 다시 열고, 아니면 먼저 받고 바꾼다 */
export async function applyUpdate() {
  if (viaSW) { location.reload(); return }
  set({ busy: true, failed: false })
  const ok = await reinstall()
  if (!ok) set({ busy: false, failed: true })
}

function showWhenVisible() {
  if (document.visibilityState === 'hidden') whenHidden = true
  else set({ ready: true })
}

/** 서버의 배포 버전과 다르면 먼저 서비스 워커에게 받게 하고, 몇 분 안에 못 하면 비상 길로 */
async function checkVersion() {
  if (import.meta.env.DEV || navigator.onLine === false || viaSW || fallbackTimer) return
  try {
    const v = ((await (await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })).json()) as { version?: string }).version
    if (!v || v === __APP_VERSION__) return
  } catch { return }
  if (!reg) { showWhenVisible(); return }
  // 예전 서비스 워커는 새 버전을 받아 놓고도 창이 다 닫히기를 기다린다: 기다리지 말라고 알린다
  reg.waiting?.postMessage({ type: 'SKIP_WAITING' })
  reg.update().catch(() => undefined)
  // 느린 인터넷이면 받는 데 오래 걸린다: 3분 기다려도 준비되지 않으면 그때 띠를 띄운다
  fallbackTimer = setTimeout(() => { if (!viaSW) showWhenVisible() }, 3 * 60_000)
}

export function startUpdates() {
  setTimeout(() => void checkVersion(), 4000)
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return
  registerSW({
    immediate: true,
    // 새 서비스 워커가 새 버전 파일을 모두 받고 자리 잡았다
    onNeedReload() {
      viaSW = true
      if (fallbackTimer) clearTimeout(fallbackTimer)
      showWhenVisible()
    },
    onRegisteredSW(_url, r) {
      if (!r) return
      reg = r
      const check = () => { if (navigator.onLine !== false) r.update().catch(() => undefined); void checkVersion() }
      setInterval(check, 15 * 60_000)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') { if (state.ready && viaSW) whenHidden = true; return }
        // 뒤에 있는 동안 받아 둔 새 버전이면 돌아오는 순간 바꾼다 (받아 둔 파일이라 바로 된다)
        if (whenHidden && viaSW) { location.reload(); return }
        if (whenHidden) { whenHidden = false; set({ ready: true }) }
        check()
      })
    },
  })
}
