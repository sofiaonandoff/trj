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

/**
 * 기본 브라우저로 여는 주소. 카카오톡은 자체 주소(kakaotalk://web/openExternal), 라인은 openExternalBrowser=1.
 * 다른 앱은 바로 여는 방법이 확실하지 않아 undefined (링크 복사·⋯ 메뉴 안내)
 */
export function externalUrl(url: string, ua = UA): string | undefined {
  if (/KAKAOTALK/i.test(ua)) return `kakaotalk://web/openExternal?url=${encodeURIComponent(url)}`
  if (/\bLine\//i.test(ua)) { const u = new URL(url); u.searchParams.set('openExternalBrowser', '1'); return u.toString() }
  return undefined
}
