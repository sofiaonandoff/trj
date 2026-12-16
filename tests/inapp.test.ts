import { externalUrl, inAppName } from '../src/lib/inApp'
let fail = 0
const check = (n: string, ok: boolean, got?: unknown) => { if (!ok) { fail++; console.log('FAIL', n, got) } }
const kakaoIos = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 10.9.0'
const kakaoAnd = 'Mozilla/5.0 (Linux; Android 14; SM-S918N Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36;KAKAOTALK 2410960'
const safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const chromeAnd = 'Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'
const insta = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0'
const url = 'https://trj-onnoff.pages.dev/#/join/abc'
check('카카오 아이폰', inAppName(kakaoIos) === '카카오톡' && externalUrl(url, kakaoIos) === 'kakaotalk://web/openExternal?url=' + encodeURIComponent(url))
check('카카오 안드로이드', inAppName(kakaoAnd) === '카카오톡' && externalUrl(url, kakaoAnd)!.startsWith('kakaotalk://'))
check('사파리·크롬은 앱 아님', !inAppName(safari) && !inAppName(chromeAnd), [inAppName(safari), inAppName(chromeAnd)])
check('인스타 아이폰: 바로 여는 방법 없음', inAppName(insta) === 'Instagram' && externalUrl(url, insta) === undefined)
check('라인: openExternalBrowser', externalUrl(url, 'Mozilla/5.0 (iPhone) Line/14.0') === 'https://trj-onnoff.pages.dev/?openExternalBrowser=1#/join/abc', externalUrl(url, 'Mozilla/5.0 (iPhone) Line/14.0'))
console.log(fail ? `${fail}개 실패` : '모두 통과')
