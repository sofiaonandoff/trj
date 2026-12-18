// 여행사 일정표 읽기 (AI 없이 규칙으로): 모리셔스 허니문 견적서의 일정 부분
import { readFileSync } from 'fs'
import { applyChoices, readItineraryRules } from '../src/lib/itinerary'
import { fixHangul } from '../src/lib/pdfText'

let fail = 0
const check = (n: string, ok: boolean, got?: unknown) => { if (!ok) { fail++; console.log('FAIL', n, JSON.stringify(got)) } }

const lines = JSON.parse(readFileSync(new URL('./fixtures/agency-itinerary-mauritius.lines.json', import.meta.url), 'utf8')) as string[]
const p = readItineraryRules(lines.join('\n'))!
const day = (d: string) => p.days.find((x) => x.date === d)?.items.map((i) => i.name) ?? []
check('11일: 2027-10-24 ~ 11-03', p.days.length === 11 && p.days[0].date === '2027-10-24' && p.days[10].date === '2027-11-03', p.days.map((d) => d.date))
check('여행지 모리셔스', p.legs[0]?.city === '모리셔스', p.legs)
check('숙소 3곳 (띄어쓰기만 다른 같은 호텔은 이어서)', JSON.stringify(p.stays.map((s) => [s.name.replace(/\s/g, ''), s.checkIn, s.checkOut])) === JSON.stringify([['세인트레지스', '2027-10-25', '2027-10-28'], ['서부선택호텔', '2027-10-28', '2027-10-30'], ['럭스벨마르', '2027-10-30', '2027-11-02']]), p.stays)
check('자유일정·식사·체크아웃 줄은 일정이 아님', day('2027-10-26').length === 0 && day('2027-11-01').length === 0, [day('2027-10-26'), day('2027-11-01')])
const dolphin = p.days.find((d) => d.date === '2027-10-29')!.items[0]
check('돌핀투어 06:00 픽업, 10시 종료 → 4시간, 설명은 노트로', dolphin.name.startsWith('돌핀투어') && dolphin.time === '06:00' && dolphin.duration === 240 && /픽업/.test(dolphin.note ?? ''), dolphin)
const heli = p.days.find((d) => d.date === '2027-10-27')!.items
check('헬기투어 하나 (꺾여 내려온 설명 줄은 노트로)', heli.length === 1 && /헬기/.test(heli[0].name) && /화/.test(heli[0].note ?? ''), heli)
check('약관 부분은 읽지 않음', day('2027-11-03').length === 2, day('2027-11-03'))
check('깨진 받침 되돌리기', fixHangul('1 읷차 읶천 국제공항 · 싞랑님 · 맋이 · 밖에서', true) === '1 일차 인천 국제공항 · 신랑님 · 많이 · 밖에서')
check('깨진 글자가 없으면 그대로', fixHangul('바깥 밖 볶음밥 닭') === '바깥 밖 볶음밥 닭')
// 고를 것: 패키지마다 다른 호텔, 택1 투어
check('고를 것 2개: 서부 호텔(슈가비치·마라디바), 북부 투어(우산거리 스냅·팜플무스 식물원)', p.choices.length === 2
  && p.choices[0].kind === 'stay' && p.choices[0].date === '2027-10-28' && p.choices[0].options.map((o) => o.name).join() === '슈가비치,마라디바' && /\$5,110/.test(p.choices[0].options[1].note ?? '')
  && p.choices[1].kind === 'item' && p.choices[1].options.map((o) => o.name).join() === '우산거리 스냅,팜플무스 식물원', p.choices)
const picked = applyChoices(p, { 0: 1, 1: 1 })
check('마라디바를 고르면 그 숙소로', picked.stays[1].name === '마라디바' && picked.stays[1].checkOut === '2027-10-30', picked.stays[1])
check('팜플무스 식물원을 고르면 북부 투어 다음에 한 곳 더', picked.days.find((d) => d.date === '2027-11-02')!.items.map((i) => i.name)[1] === '팜플무스 식물원', picked.days.find((d) => d.date === '2027-11-02'))
const later = applyChoices(p, {})
check('나중에 정하면 그대로 (선택지는 메모)', later.stays[1].name.replace(/\s/g, '') === '서부선택호텔' && /슈가비치/.test(later.stays[1].note ?? ''), later.stays[1])
console.log(fail ? `${fail}개 실패` : '모두 통과')
