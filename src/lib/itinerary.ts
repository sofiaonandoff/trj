/**
 * 여행사가 짜 준 일정표(견적서 PDF·사진·붙여 넣은 글)로 여행을 만든다.
 * 1) 글을 뽑는다: PDF는 기기 안에서(pdf.js), 사진은 기기 안의 글자 인식으로
 * 2) AI(Gemini, 서버 /api/plan)가 날짜별 일정·숙소·항공편으로 정리한다
 *    AI를 못 쓰면 'N일차 / 10/25 / 호텔: …' 꼴의 일정표를 규칙으로 읽는다
 * 3) 장소·숙소 위치를 확인한다: AI 좌표가 그 여행지 안이면 쓰고, 아니면 이름으로 지도에서 찾는다
 */
import { AIRPORTS, airport, loadWorldAirports } from '../data/airports'
import { categoryByName } from '../data/destinations'
import { tr } from '../i18n'
import { buildTrip, putFlight, putStay } from '../store'
import type { Category, Flight, Place, Stay, Trip } from '../types'
import { AiError, aiMessage, call } from './ai'
import { searchAirports, searchPlaces } from './geocode'
import { addDays, dateRange, km, uid } from './util'

export interface ItinItem { name: string; category: Category | 'move'; time?: string; duration?: number; note?: string; lat?: number; lng?: number }
export interface ItinPlan {
  title?: string
  legs: { city: string; country?: string; lat?: number; lng?: number; start: string; end: string }[]
  days: { date: string; items: ItinItem[] }[]
  stays: { name: string; checkIn: string; checkOut: string; note?: string; lat?: number; lng?: number }[]
  flights: { flightNo?: string; from: string; to: string; depDate: string; depTime?: string; arrDate?: string; arrTime?: string }[]
}

const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
const isTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
const str = (v: unknown, max = 120) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const coord = (lat: unknown, lng: unknown) => {
  const a = Number(lat), b = Number(lng)
  return Number.isFinite(a) && Number.isFinite(b) && (a || b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 ? { lat: a, lng: b } : undefined
}
const CATS: (Category | 'move')[] = ['sight', 'food', 'cafe', 'shop', 'nature', 'culture', 'relax', 'night', 'stay', 'move']

/* ── 1. 글 뽑기 ── */
export async function itineraryText(input: File | string, onStage?: (s: string) => void): Promise<string> {
  if (typeof input === 'string') return input
  if (input.type === 'application/pdf' || /\.pdf$/i.test(input.name)) {
    onStage?.(tr('PDF 글자를 읽는 중'))
    const { pdfLines } = await import('./pdfText')
    return (await pdfLines(input, 20)).map((l) => l.text).join('\n')
  }
  onStage?.(tr('사진 글자를 읽는 중'))
  const { recognize } = await import('./ocr')
  const r = await recognize(input, [['kor', 'eng']], (p) => onStage?.(tr('글자 인식 준비 중 {0}%', Math.round(p * 100))))
  return r.lines.map((l) => l.text).join('\n')
}

/* ── 2-a. AI로 정리 ── */
function cleanPlan(raw: Record<string, unknown>): ItinPlan {
  const arr = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : [])
  const days = arr(raw.days).filter((d) => isDate(d.date)).map((d) => ({
    date: d.date as string,
    items: arr(d.items).map((x): ItinItem | null => {
      const name = str(x.name, 80)
      if (!name) return null
      const dur = Math.round(Number(x.duration))
      return {
        name, category: CATS.includes(x.category as Category) ? (x.category as Category | 'move') : 'sight',
        time: isTime(x.time) ? x.time : undefined, duration: Number.isFinite(dur) && dur > 0 ? Math.min(720, Math.max(15, dur)) : undefined,
        note: str(x.note, 240) || undefined, ...coord(x.lat, x.lng),
      }
    }).filter((x): x is ItinItem => Boolean(x)),
  }))
  return {
    title: str(raw.title, 60) || undefined,
    legs: arr(raw.legs).filter((l) => str(l.city) && isDate(l.start) && isDate(l.end)).map((l) => ({ city: str(l.city, 40), country: str(l.country, 40) || undefined, ...coord(l.lat, l.lng), start: l.start as string, end: l.end as string })),
    days,
    stays: arr(raw.stays).filter((s) => str(s.name) && isDate(s.checkIn) && isDate(s.checkOut) && (s.checkOut as string) > (s.checkIn as string))
      .map((s) => ({ name: str(s.name, 80), checkIn: s.checkIn as string, checkOut: s.checkOut as string, note: str(s.note, 300) || undefined, ...coord(s.lat, s.lng) })),
    flights: arr(raw.flights).filter((f) => /^[A-Z]{3}$/.test(str(f.from)) && /^[A-Z]{3}$/.test(str(f.to)) && isDate(f.depDate))
      .map((f) => ({ flightNo: str(f.flightNo, 10) || undefined, from: str(f.from), to: str(f.to), depDate: f.depDate as string, depTime: isTime(f.depTime) ? f.depTime : undefined, arrDate: isDate(f.arrDate) ? f.arrDate : undefined, arrTime: isTime(f.arrTime) ? f.arrTime : undefined })),
  }
}

/* ── 2-b. 규칙으로 읽기 ('N일차', '10/25(월)', '호텔: 세인트레지스') ── */
const MEAL = /^(조|중|석)\s*[:：]|기\s*내\s*식|리조트\s*식|불\s*포\s*함|투\s*어\s*식|현지\s*식|호텔\s*식/
const SKIP = /자유\s*일정|체크\s*(아웃|인)|휴식$|^호텔\s*[:：]|^식\s*사$|^일\s*자|여행\s*일정/
/** 일정표가 끝나고 안내·약관이 시작되는 줄 */
const END = /감사합니다|유의\s*사항|여권\s*\/\s*비자|쇼핑\s*안내|^\W*(불)?포함\s*(사항|내역)|취소\s*규정|약관/
/** 일정 항목다운 줄 (설명이 꺾여 내려온 줄과 가르기) */
const ACT = /투어|파크|공항|출발|도착|이동|관광|방문|미팅|크루즈|카타마란|체험|스냅|시내|박물관|해변|비치|섬\b|폭포|사원|마켓|시장|쇼|공연|레스토랑|디너|스파/
export function readItineraryRules(text: string, yearHint?: number): ItinPlan | null {
  const year = Number(text.match(/(20\d{2})\s*년/)?.[1]) || yearHint || new Date().getFullYear()
  const lines = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const days: { date?: string; items: ItinItem[]; hotel?: string }[] = []
  let cur: (typeof days)[number] | undefined
  let lastMonth = 0, y = year
  const dateOf = (m: number, d: number) => {
    if (lastMonth && m < lastMonth) y++ // 12월 → 1월
    lastMonth = m
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  }
  let noteOpen = false, carry = ''
  for (const raw of lines) {
    let l = raw
    const head = l.match(/^(\d{1,2})\s*일\s*차\s*(.*)$/)
    if (head) { cur = { items: [] }; days.push(cur); l = head[2]; noteOpen = false; carry = '' }
    if (!cur) continue
    if (cur.date && !MEAL.test(l) && END.test(l)) break
    const dm = l.match(/^(\d{1,2})\s*\/\s*(\d{1,2})\s*(?:\([^)]*\))?\s*(.*)$/)
    if (dm && !cur.date) { cur.date = dateOf(+dm[1], +dm[2]); l = dm[3] }
    const hotel = l.match(/^호텔\s*[:：]\s*(.+)$/)
    if (hotel) { cur.hotel = hotel[1].trim(); continue }
    l = l.replace(/\s*(기\s*내\s*식|리조트\s*식)\s*$/, '').trim()
    if (!l || MEAL.test(l) || SKIP.test(l)) { carry = ''; continue }
    const prev = cur.items[cur.items.length - 1]
    const isNote = /^[-*•·]/.test(l)
    // 앞 일정의 설명: '-'로 시작하는 줄, 설명 다음에 꺾여 내려온 줄, 문장(…다. …요.)
    // (설명이 꺾인 줄: 일정 낱말이 없거나, 길거나 쉼표가 있거나, '원 방문'처럼 낱말 조각으로 시작)
    const wrapped = noteOpen && (!ACT.test(l) || l.length > 28 || /,/.test(l) || /^[가-힣]\s/.test(l))
    if (prev && (isNote || wrapped || /(다|요)\.?$/.test(l))) {
      prev.note = [prev.note, l.replace(/^[-*•·]\s*/, '')].filter(Boolean).join(isNote ? ' · ' : ' ').slice(0, 240)
      noteOpen = true
      continue
    }
    noteOpen = false
    if (l.length < 3 || /^[\d\s~:./()-]+$/.test(l)) continue
    // '픽업 드라이버 미팅 후'처럼 다음 줄로 이어지는 앞부분
    if (/후$/.test(l)) { carry = l; continue }
    if (carry) { l = `${carry} ${l}`; carry = '' }
    const time = l.match(/(?:오전|AM)?\s*(\d{1,2})\s*[~∼-]?\s*\d{0,2}\s*시\s*픽업/)?.[1]
    // 괄호 속 조건('( 그룹, 차량포함)', '( 일요일불가)')은 이름에서 떼어 설명으로
    const cond = [...l.matchAll(/\(\s*([^)]*(?:차량|그룹|포함|불가|별도|선택)[^)]*)\)/g)].map((m) => m[1].trim())
    cur.items.push({ name: l.replace(/\s*\(\s*[^)]*(?:차량|그룹|포함|불가|별도|선택)[^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80), note: cond.join(' · ') || undefined, category: /공항|출발$|도착$|이동/.test(l) ? 'move' : categoryByName(l) ?? 'sight', time: time ? `${time.padStart(2, '0')}:00` : undefined })
  }
  // 픽업 시각이 설명에만 있으면 ('대략 오전 06~08 시 픽업') 가장 이른 시각을 일정 시각으로
  for (const d of days) for (const it of d.items) {
    const m = !it.time && it.note?.match(/(\d{1,2})\s*(?:[~∼-]\s*\d{1,2}\s*)?시\s*픽업/)
    if (m && +m[1] < 24) it.time = `${m[1].padStart(2, '0')}:00`
    const end = it.note?.match(/(\d{1,2})\s*[:시]\s*(\d{2})?\s*(?:[~∼-]\s*\d{1,2}\s*[:시]?\s*\d{0,2}\s*)?투어\s*종료/)
    if (it.time && end) { const e = +end[1] * 60 + (+end[2] || 0), b = +it.time.slice(0, 2) * 60; if (e > b) it.duration = e - b }
  }
  const dated = days.filter((d): d is (typeof days)[number] & { date: string } => Boolean(d.date))
  if (dated.length < 2) return null
  // 같은 호텔이 이어지는 밤들을 한 숙소로
  const stays: ItinPlan['stays'] = []
  for (const d of dated) {
    if (!d.hotel) continue
    const last = stays[stays.length - 1]
    // 띄어쓰기만 다른 같은 호텔('럭스벨마르' / '럭스 벨마르')은 이어진 숙박
    if (last && last.name.replace(/\s/g, '') === d.hotel.replace(/\s/g, '') && last.checkOut === d.date) { last.checkOut = addDays(d.date, 1); if (d.hotel.includes(' ')) last.name = d.hotel }
    else stays.push({ name: d.hotel, checkIn: d.date, checkOut: addDays(d.date, 1), note: /선택/.test(d.hotel) ? tr('일정표에서 고를 숙소입니다. 정해지면 이름을 바꾸세요') : undefined })
  }
  // 여행지: 문서 맨 앞의 [모리셔스] 같은 꺾쇠, 없으면 제목 줄의 낱말
  const dest = text.match(/\[\s*([^\]\d]{2,20}?)\s*\]/)?.[1]?.trim()
  const first = dated[0].date, last = dated[dated.length - 1].date
  return {
    title: dest ? `${dest} ${tr('{0}박 {1}일', dateRange(first, last).length - 1, dateRange(first, last).length)}` : undefined,
    legs: dest ? [{ city: dest, start: first, end: last }] : [],
    days: dated.map((d) => ({ date: d.date, items: d.items })),
    stays,
    flights: [],
  }
}

export interface ItinRead { plan: ItinPlan; via: 'ai' | 'rules'; aiError?: string }
export async function readItinerary(text: string, yearHint?: number): Promise<ItinRead> {
  const year = Number(text.match(/(20\d{2})\s*년/)?.[1]) || yearHint
  try {
    const raw = await call<Record<string, unknown>>({ mode: 'itinerary', text: text.slice(0, 24000), year })
    const plan = cleanPlan(raw)
    if (plan.days.length) return { plan, via: 'ai' }
    throw new AiError('bad_output')
  } catch (e) {
    const rules = readItineraryRules(text, year)
    if (rules) return { plan: rules, via: 'rules', aiError: aiMessage(e) }
    throw new Error(e instanceof AiError && e.code !== 'bad_output' ? aiMessage(e) : tr('일정표에서 날짜별 일정을 찾지 못했습니다. 일차와 날짜(10/25)가 적힌 일정표인지 확인하세요'))
  }
}

/* ── 3. 여행 만들기 ── */
type LL = { lat: number; lng: number }
/** 여행지 안의 좌표인가 (섬나라·도시는 150km, 넓은 나라는 400km) */
const inside = (c: LL | undefined, center: LL, r = 400) => Boolean(c && km(c, center) <= r)

/** 여행지에서 가장 가까운 공항 ('모리셔스 국제공항'처럼 나라 이름으로 적힌 공항) */
function nearestAirport(c: LL) {
  let best: (typeof AIRPORTS)[number] | undefined
  for (const a of AIRPORTS) if (!best || km(c, a) < km(c, best)) best = a
  return best && km(c, best) <= 300 ? best : undefined
}

async function locate(name: string, near: LL, given?: LL): Promise<LL | undefined> {
  if (inside(given, near)) return given
  // 괄호·'(선택)'·'투어' 같은 꼬리를 떼고 찾는다
  const q = name.replace(/\([^)]*\)/g, '').replace(/\s*(투어|관광|이동|방문|진행)$/g, '').trim()
  for (const query of [...new Set([name, q])].filter((x) => x.length >= 2)) {
    const hit = (await searchPlaces(query, near).catch(() => [])).find((x) => !x.airport && km(near, x) <= 400)
    if (hit) return hit
  }
  return undefined
}

export interface ItinResult { trip: Trip; places: number; stays: number; flights: number; unplaced: string[]; via: 'ai' | 'rules'; aiError?: string }

export async function tripFromItinerary(read: ItinRead, people: { name: string; email?: string }[], onStage?: (s: string) => void): Promise<ItinResult> {
  const { plan } = read
  const dates = plan.days.map((d) => d.date).sort()
  const start = dates[0], end = dates[dates.length - 1]
  // 여행지: AI가 준 구간, 없으면 문서의 여행지를 지도에서 찾는다
  onStage?.(tr('여행지를 찾는 중'))
  const legs = plan.legs.length ? plan.legs : [{ city: plan.title?.split(' ')[0] ?? tr('여행'), start, end }]
  const legInputs = await Promise.all(legs.map(async (l, i) => {
    let at = coord(l.lat, l.lng)
    if (!at) at = (await searchPlaces(l.city, undefined, undefined, [], { areas: true }).catch(() => []))[0]
    // 첫 구간은 출발일부터, 마지막 구간은 돌아오는 날까지 (인천 출발·도착 날도 여행에 든다)
    return { city: l.city, country: l.country, lat: at?.lat, lng: at?.lng, start: i === 0 ? start : l.start, end: i === legs.length - 1 ? end : l.end }
  }))
  const trip = buildTrip({ legs: legInputs, pace: 'normal', interests: [], people, recommend: false })
  if (plan.title) trip.title = plan.title
  const legOfDate = (date: string) => {
    const k = legInputs.findIndex((l) => date >= l.start && date <= l.end)
    const l = legInputs[k < 0 ? 0 : k]
    return { lat: l.lat ?? trip.lat, lng: l.lng ?? trip.lng }
  }

  // 숙소
  onStage?.(tr('숙소 위치를 찾는 중'))
  let stays = 0
  for (const s of plan.stays) {
    const center = legOfDate(s.checkIn)
    const at = /선택/.test(s.name) ? undefined : await locate(s.name, center, coord(s.lat, s.lng))
    const stay: Stay = { id: uid(), name: s.name, lat: (at ?? center).lat, lng: (at ?? center).lng, checkIn: s.checkIn, checkOut: s.checkOut, note: s.note }
    putStay(trip, stay); stays++
  }

  // 장소: 날짜별로, 위치를 확인해서
  onStage?.(tr('장소 위치를 찾는 중'))
  await loadWorldAirports()
  const unplaced: string[] = []
  let places = 0
  for (const d of plan.days) {
    const day = trip.days.find((x) => x.date === d.date)
    if (!day) continue
    const center = legOfDate(d.date)
    // 위치를 못 찾은 일정은 그 날 묵는(또는 떠나는) 숙소 자리에: 섬 한가운데보다 이동 시간이 맞다
    const home = (trip.stays ?? []).find((x) => x.checkIn <= d.date && d.date < x.checkOut) ?? (trip.stays ?? []).find((x) => x.checkOut === d.date)
    const fallback = home && !/선택/.test(home.name) ? { lat: home.lat, lng: home.lng } : center
    for (const it of d.items) {
      // 공항(인천·두바이·모리셔스): 앱의 공항 목록에서 (여행지에서 멀어도 된다)
      const word = it.name.match(/([가-힣A-Za-z]{2,})\s*(?:국제\s*)?공항/)?.[1]
      const ap = /공항|airport/i.test(it.name) ? searchAirports(`${word ?? it.name} 공항`)[0] ?? (word && legs.some((l) => l.city.includes(word) || word.includes(l.city)) ? nearestAirport(center) : undefined) : undefined
      const at = ap ? { lat: ap.lat, lng: ap.lng }
        : it.category === 'move' ? (inside(coord(it.lat, it.lng), center, 20000) ? coord(it.lat, it.lng) : undefined) ?? (await locate(it.name, center))
        : await locate(it.name, center, coord(it.lat, it.lng))
      if (!at) unplaced.push(it.name)
      const p: Place = {
        id: uid(), name: it.name, lat: (at ?? fallback).lat, lng: (at ?? fallback).lng,
        category: it.category === 'move' ? 'move' as Category : it.category, time: it.time, duration: it.duration ?? (it.category === 'move' ? 30 : 120),
        note: [it.note, !at && (fallback === center ? tr('위치를 찾지 못해 여행지 가운데에 두었습니다') : tr('위치를 찾지 못해 그 날 숙소 자리에 두었습니다'))].filter(Boolean).join(' · ') || undefined,
      }
      day.items.push(p); places++
    }
  }

  // 항공편: 공항을 알고 시각이 있는 구간만 표로 (시각이 없으면 일정의 '출발·도착' 항목으로 남는다)
  let flights = 0
  for (const f of plan.flights) {
    if (!airport(f.from) || !airport(f.to) || !f.depTime || !f.arrTime) continue
    const fl: Flight = { id: uid(), flightNo: f.flightNo ?? '', from: f.from, to: f.to, depDate: f.depDate, depTime: f.depTime, arrDate: f.arrDate ?? f.depDate, arrTime: f.arrTime }
    putFlight(trip, fl); flights++
  }
  return { trip, places, stays, flights, unplaced, via: read.via, aiError: read.aiError }
}
