/**
 * 메신저·SNS 앱 안의 브라우저 (카카오톡, 라인, 인스타그램, 페이스북, 네이버, 밴드 …).
 * 이 안에서는 Google 로그인·파일 선택 화면이 막히거나 'API 개발자 키가 잘못되었습니다' 오류가 난다.
 * 초대 링크는 휴대폰 기본 브라우저(사파리·크롬)에서 열어야 한다.
 */
const UA = typeof navigator === 'undefined' ? '' : navigator.userAgent

export const inAppName = (ua = UA): string | undefined =>
  /KAKAOTALK/i.test(ua) ? '카카오톡'
  : /\bLine\//i.test(ua) ? 'LINE'
  : /Instagram/i.test(ua) ? 'Instagram'
  : /FBAN|FBAV|FB_IAB/i.test(ua) ? 'Facebook'
  : /NAVER\(inapp|NAVER/i.test(ua) && !/Whale/i.test(ua) ? '네이버'
  : /BAND\//i.test(ua) ? '밴드'
  : /DaumApps/i.test(ua) ? '다음'
  : /everytimeApp|Twitter|Snapchat|; wv\)/i.test(ua) ? '앱'
  : undefined

const android = (ua = UA) => /Android/i.test(ua)

/**
 * 크롬 앱으로 여는 안드로이드 주소 (intent). 이 형식은 주소의 '#…'을 쓸 수 없어서,
 * 화면 경로(#/join/…)는 ?r= 로 옮겨 보내고 열린 쪽에서 되돌린다 (restoreRoute).
 * 크롬이 없으면 browser_fallback_url로 기본 브라우저
 */
export function chromeIntent(url: string): string {
  const u = new URL(url)
  if (u.hash.length > 1) { u.searchParams.set('r', u.hash.slice(1)); u.hash = '' }
  const scheme = u.protocol.replace(':', '')
  return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=${scheme};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(u.toString())};end`
}

/**
 * 밖의 브라우저로 여는 주소.
 * - 안드로이드(카카오톡 등 앱 안 브라우저): 크롬 앱으로 (intent)
 * - 아이폰 카카오톡: 카카오톡의 '기본 브라우저로 열기' 주소 (사파리, 기본 브라우저를 크롬으로 바꿨으면 크롬)
 * - 라인: openExternalBrowser=1
 * 그 밖의 아이폰 앱은 바로 여는 방법이 확실하지 않아 undefined (링크 복사·⋯ 메뉴 안내)
 */
export function externalUrl(url: string, ua = UA): string | undefined {
  if (!inAppName(ua)) return undefined
  if (android(ua)) return chromeIntent(url)
  if (/KAKAOTALK/i.test(ua)) return `kakaotalk://web/openExternal?url=${encodeURIComponent(url)}`
  if (/\bLine\//i.test(ua)) { const u = new URL(url); u.searchParams.set('openExternalBrowser', '1'); return u.toString() }
  return undefined
}

/** 크롬으로 넘어오며 ?r= 로 옮겨 온 화면 경로를 #으로 되돌린다 (앱을 그리기 전에 부른다) */
export function restoreRoute() {
  if (typeof location === 'undefined') return
  const q = new URLSearchParams(location.search)
  const r = q.get('r')
  if (!r || location.hash.length > 1) return
  q.delete('r')
  const rest = q.toString()
  history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}#${r.startsWith('/') ? r : `/${r}`}`)
}

/**
 * 메신저 앱 안에서 TRJ가 열리면 한 번 바로 밖의 브라우저로 넘긴다 (초대·보기·홈 어느 링크든).
 * 넘어가지 않으면(앱이 막았거나 되돌아오면) 화면 위 안내 띠로 다시 누를 수 있게 한다
 */
export function leaveInApp(): boolean {
  if (typeof location === 'undefined') return false
  const ext = externalUrl(location.href)
  if (!ext) return false
  try { if (sessionStorage.getItem('trj-ext-tried')) return false; sessionStorage.setItem('trj-ext-tried', '1') } catch { /* 저장 못 해도 한 번 넘긴다 */ }
  location.href = ext
  return true
}

/** 넘기는 버튼 이름: 안드로이드는 크롬, 아이폰은 기본 브라우저 */
export const openOutsideLabel = (ua = UA) => (android(ua) ? '크롬으로 열기' : '기본 브라우저로 열기')
