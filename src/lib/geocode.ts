import { AIRPORTS } from '../data/airports'
import { categoryByName } from '../data/destinations'
import { lang, tr } from '../i18n'
import { EN } from '../i18n.en'
import type { Category } from '../types'

export interface GeoResult {
  name: string
  /** 현지 표기 (이름과 다를 때만). 예: ท่าอากาศยานสุวรรณภูมิ */
  local?: string
  detail: string
  lat: number
  lng: number
  country: string
  category: Category
  /** 앱에 들어 있는 공항 목록에서 찾은 결과 */
  airport?: string
  /** 나라·지역·도시·섬 같은 '여행지'인가 (여행지 고르기에서 가게보다 먼저) */
  area?: boolean
}

const guess = (cls: string, type: string): Category => {
  // 낱말 전체로 비교한다 ('public_bath'의 pub이 술집으로, 'sauna'가 다른 것으로 잡히지 않게)
  if (/^(spa|sauna|public_bath|hot_spring|massage|swimming_area|water_park|bath)$/.test(type) || cls === 'healthcare' && type === 'massage') return 'relax'
  if (/^(restaurant|fast_food|food_court|bar|pub|biergarten|ice_cream)$/.test(type)) return 'food'
  if (/cafe|bakery/.test(type)) return 'cafe'
  if (cls === 'shop' || /mall|marketplace/.test(type)) return 'shop'
  if (/park|garden|beach|peak|forest|nature/.test(type) || cls === 'natural') return 'nature'
  if (/museum|gallery|temple|shrine|place_of_worship|theatre|castle/.test(type)) return 'culture'
  if (/hotel|hostel|guest_house|apartment|motel/.test(type)) return 'stay'
  if (cls === 'aeroway' || cls === 'railway' || /aerodrome|terminal|station|bus_station|ferry_terminal|halt|subway_entrance/.test(type)) return 'move'
  return 'sight'
}

const norm = (s: string) => s.toLowerCase().normalize('NFKC')
const AIRPORT_WORDS = /\b(airport|international|intl|int'l)\b|국제공항|공항/g

/**
 * 앱에 들어 있는 공항 목록에서 먼저 찾는다. 한국어·영어 이름과 공항 코드로 찾을 수 있다.
 * 예: "bangkok airport", "방콕 공항", "BKK"
 */
export function searchAirports(q: string): GeoResult[] {
  const query = norm(q)
  const words = query.replace(AIRPORT_WORDS, ' ').split(/\s+/).filter(Boolean)
  const askedAirport = AIRPORT_WORDS.test(query) || /^[a-z]{3}$/i.test(q.trim())
  AIRPORT_WORDS.lastIndex = 0
  if (!words.length && !askedAirport) return []
  const enOf = (ko: string) => EN[ko] ?? ''
  return AIRPORTS.filter((a) => {
    // 화면 언어와 상관없이 두 언어 이름을 모두 본다 (데이터는 한국어 이름이 열쇠다)
    const koCity = Object.keys(EN).find((k) => EN[k] === a.city) ?? a.city
    const koName = Object.keys(EN).find((k) => EN[k] === a.name) ?? a.name
    const hay = norm([a.code, a.city, a.name, koCity, koName, enOf(koCity), enOf(koName)].join(' '))
    if (/^[a-z]{3}$/.test(query.trim()) && a.code.toLowerCase() === query.trim()) return true
    return askedAirport && words.every((w) => hay.includes(w))
  }).map((a) => ({
    name: `${a.name} (${a.code})`, detail: `${a.city} · ${tr('공항')}`, lat: a.lat, lng: a.lng, country: '', category: 'move' as Category, airport: a.code,
  }))
}

type Row = {
  name?: string; display_name: string; lat: string; lon: string; category?: string; type?: string
  address?: { country?: string }; namedetails?: Record<string, string>
  addresstype?: string; place_rank?: number
}

/** 나라·주·도시·마을·섬·군도 (OSM 장소 종류) */
const AREA = /^(country|state|region|province|county|city|town|village|municipality|island|islet|archipelago|district)$/

/**
 * OpenStreetMap Nominatim으로 장소를 찾는다. near가 있으면 그 주변 결과를 먼저 보여 준다.
 * 현지 문자(태국어 등)로만 등록된 곳도 고른 언어 → 영어 → 국제 표기 순으로 읽을 수 있는 이름을 쓴다.
 */
/**
 * 두 번째 검색 (Photon, OpenStreetMap): 쓰는 중인 낱말('shelly bea')도 찾고 오타에 너그럽다.
 * 여행 구간 근처를 먼저. 실패하면 빈 목록 (Nominatim 결과만 쓴다)
 */
async function searchPhoton(q: string, near?: { lat: number; lng: number }, signal?: AbortSignal, layers?: string[]): Promise<GeoResult[]> {
  try {
    const u = new URL('https://photon.komoot.io/api/')
    u.search = new URLSearchParams({ q, limit: '8', ...(lang === 'en' ? { lang: 'en' } : {}), ...(near ? { lat: String(near.lat), lon: String(near.lng), location_bias_scale: '0.3' } : {}) }).toString()
    // 여행지 고르기: 나라·주·도시만
    for (const l of layers ?? []) u.searchParams.append('layer', l)
    const res = await fetch(u, { signal })
    if (!res.ok) return []
    type F = { geometry: { coordinates: [number, number] }; properties: Record<string, string | undefined> }
    const j = (await res.json()) as { features?: F[] }
    return (j.features ?? []).filter((f) => f.properties.name && f.geometry?.coordinates).map((f): GeoResult => {
      const p = f.properties
      const place = [p.district ?? p.locality, p.city ?? p.county, p.state].filter((x, i, a): x is string => Boolean(x) && a.indexOf(x) === i)
      return { name: p.name!, detail: place.slice(0, 3).join(', '), lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], country: p.country ?? '', category: categoryByName(p.name!) ?? guess(p.osm_key ?? '', p.osm_value ?? ''), area: Boolean(layers) || AREA.test(p.type ?? '') || (p.osm_key === 'place' && AREA.test(p.osm_value ?? '')) }
    })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    return []
  }
}

/** 같은 곳인가 (이름이 같고 300m 안) */
/** 같은 곳: 이름이 같고 가까우면. 나라·도시는 검색 서버마다 가운데 점이 달라 넓게 (0.5도 ≈ 50km) */
const samePlace = (a: GeoResult, b: GeoResult) => {
  if (norm(a.name) !== norm(b.name)) return false
  const d = a.area || b.area ? 0.5 : 0.003
  return Math.abs(a.lat - b.lat) < d && Math.abs(a.lng - b.lng) < d * 1.3
}

/**
 * 장소 검색: Nominatim(정확한 이름, 한국어 이름)과 Photon(쓰는 중인 낱말, 오타)을 함께 묻고 합친다.
 * 한글로 찾았는데 아무것도 없으면 ('셸리 비치') 영어로 옮겨 한 번 더 찾는다.
 */
type Anchor = { lat: number; lng: number }

/** 한국 안인가 (제주·울릉도까지) */
const inKorea = (p?: Anchor) => Boolean(p && p.lat > 33 && p.lat < 38.7 && p.lng > 124.5 && p.lng < 131)
/** 카카오맵 분류 → 앱 분류 (FD6 음식점, CE7 카페, AT4 관광명소, CT1 문화시설, AD5 숙박, SW8 지하철역 …) */
const kakaoCat = (group: string, kind: string, name: string): Category => {
  const byName = categoryByName(name)
  if (byName) return byName
  if (group === 'CE7' || /카페|제과|베이커리|디저트/.test(kind)) return 'cafe'
  if (group === 'FD6') return /술집|호프|바$|포차|이자카야/.test(kind) ? 'night' : 'food'
  if (group === 'AD5') return 'stay'
  if (group === 'CT1' || /박물관|미술관|사찰|절|성당|교회|공연|전시/.test(kind)) return 'culture'
  if (group === 'SW8' || /역$|터미널|공항|항구|여객/.test(kind)) return 'move'
  if (group === 'MT1' || group === 'CS2' || /시장|쇼핑|백화점|아울렛|상가/.test(kind)) return 'shop'
  if (/해수욕장|해변|공원|산$|숲|수목원|계곡|폭포|호수/.test(kind)) return 'nature'
  if (/찜질방|온천|사우나|스파|마사지/.test(kind)) return 'relax'
  return 'sight'
}
/**
 * 카카오맵으로 찾는다 (서버 /api/places). 한국의 작은 가게·체육관은 OpenStreetMap에 거의 없다 (부산 웨이브락 클라이밍 서면점·남천점).
 * 서버에 키가 없거나 실패하면 빈 목록
 */
/** 마지막 카카오 검색 결과: 꺼져 있음(키 없음)·거절(키·카카오맵 설정)·오류. 검색 화면에 안내를 띄운다 */
export let kakaoState: 'ok' | 'off' | 'refused' | 'error' | undefined
async function searchKakao(q: string, near?: Anchor, signal?: AbortSignal): Promise<GeoResult[]> {
  try {
    const res = await fetch('/api/places', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q, lat: near?.lat, lng: near?.lng }), signal })
    const j = (await res.json().catch(() => ({}))) as { off?: boolean; code?: number; places?: { name: string; detail: string; lat: number; lng: number; kind: string; group: string }[] }
    kakaoState = j.off ? 'off' : !res.ok ? (j.code === 401 || j.code === 403 ? 'refused' : 'error') : 'ok'
    return (j.places ?? []).map((p) => ({ name: p.name, detail: [p.kind, p.detail].filter(Boolean).join(' · '), lat: p.lat, lng: p.lng, country: '대한민국', category: kakaoCat(p.group, p.kind, p.name) }))
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    return []
  }
}
const kmBetween = (a: Anchor, b: Anchor) => {
  const r = Math.PI / 180, x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r
  return Math.hypot(x, y) * 6371
}

/**
 * others: 여러 나라·도시를 도는 여행의 다른 구간들 (뉴질랜드 + 시드니).
 * 지금 날짜의 구간(near)만 보면 같은 이름이 많은 쪽(뉴질랜드의 Shelly Beach들)이 결과를 다 채워서,
 * 다른 구간 근처도 함께 찾아 섞는다. 순서: 지금 구간 근처 → 다른 구간 근처 → 그 밖
 */
/** opts.areas: 여행지 고르기 — 나라·도시·섬을 먼저 보이고 카카오(가게) 검색은 쓰지 않는다 */
export async function searchPlaces(q: string, near?: Anchor, signal?: AbortSignal, others: Anchor[] = [], opts: { areas?: boolean } = {}): Promise<GeoResult[]> {
  const far = near ? others.filter((o, i) => kmBetween(o, near) > 150 && others.findIndex((x) => kmBetween(x, o) < 150) === i).slice(0, 3) : []
  // 한국 구간이 있거나(지금·다른 구간), 한글로 찾으면 카카오맵도 함께. 한국 장소는 카카오 결과를 먼저
  // 위치 없이 한글로 찾을 때(여행지 고르기 등)는 카카오를 부르지 않는다: '모리셔스'로 한국의 같은 이름 가게가 앞을 채웠다
  const korea = opts.areas ? null : [near, ...far].find(inKorea) ?? null
  const runs = [searchNominatim(q, near, signal), searchPhoton(q, near, signal), ...far.flatMap((o) => [searchNominatim(q, o, signal), searchPhoton(q, o, signal)]),
    ...(opts.areas ? [searchPhoton(q, near, signal, ['country', 'state', 'city', 'county', 'district'])] : [])]
  const kakao = korea !== null ? searchKakao(q, korea, signal) : Promise.resolve([])
  const [got, kr] = await Promise.all([Promise.allSettled(runs), kakao.catch((e) => { if ((e as Error).name === 'AbortError') throw e; return [] as GeoResult[] })])
  const [a, b] = got
  if (a.status === 'rejected' && (a.reason as Error)?.name === 'AbortError') throw a.reason
  const merged: GeoResult[] = [...kr.slice(0, 8)]
  for (const r of got) if (r.status === 'fulfilled') for (const p of r.value) if (!merged.some((m) => samePlace(m, p))) merged.push(p)
  const anchors = near ? [near, ...far] : []
  const rank = (p: GeoResult) => { if (p.airport) return -1; const i = anchors.findIndex((x) => kmBetween(x, p) < 150); return i < 0 ? anchors.length : i }
  // 지금 구간 근처 다섯 곳 → 다른 구간마다 세 곳 → 나머지 (다른 도시 결과가 스크롤 아래로 묻히지 않게)
  const order = (): GeoResult[] => {
    const groups = anchors.map((_, k) => merged.filter((p) => rank(p) === k))
    const head = [...merged.filter((p) => rank(p) < 0), ...groups[0].slice(0, 5), ...groups.slice(1).flatMap((g) => g.slice(0, 3))]
    return [...head, ...merged.filter((p) => !head.includes(p))]
  }
  const ordered = anchors.length > 1 ? order() : merged
  // 여행지 고르기: 나라·도시·섬을 먼저 (검색 서버의 순서는 그대로 두고 같은 무리 안에서)
  const all = (opts.areas ? [...ordered.filter((p) => p.area), ...ordered.filter((p) => !p.area)] : ordered).slice(0, anchors.length > 1 ? 12 : 10)
  if (!all.length && a.status === 'rejected' && b.status !== 'fulfilled') throw a.reason
  if (all.length || !/[가-힣]/.test(q)) return all
  // 한글 이름으로는 지도에 없는 외국 장소: 영어로 옮겨 다시 찾는다
  const { translateTexts } = await import('./translate')
  // 번역이 오래 걸리면(기기 번역 모델을 받는 중, 서버가 붐빔) 기다리지 않는다
  const [en] = await Promise.race([translateTexts([q], 'en').catch(() => [q]), new Promise<string[]>((r) => setTimeout(() => r([q]), 6000))])
  return en && en !== q && !/[가-힣]/.test(en) ? searchPlaces(en, near, signal, others, opts) : all
}

async function searchNominatim(q: string, near?: { lat: number; lng: number }, signal?: AbortSignal): Promise<GeoResult[]> {
  const u = new URL('https://nominatim.openstreetmap.org/search')
  u.search = new URLSearchParams({ format: 'jsonv2', limit: '8', 'accept-language': `${lang},en`, addressdetails: '1', namedetails: '1', q }).toString()
  if (near) u.searchParams.set('viewbox', `${near.lng - 0.7},${near.lat + 0.7},${near.lng + 0.7},${near.lat - 0.7}`)
  const res = await fetch(u, { signal })
  if (!res.ok) throw new Error(`검색 서버 응답 ${res.status}`)
  const rows = (await res.json()) as Row[]
  const found = rows.map((r): GeoResult => {
    const parts = r.display_name.split(', ')
    const nd = r.namedetails ?? {}
    const local = nd.name ?? r.name ?? parts[0]
    const name = nd[`name:${lang}`] ?? nd['name:en'] ?? nd.int_name ?? nd['official_name:en'] ?? r.name ?? parts[0]
    return {
      name, local: local && local !== name ? local : undefined,
      detail: parts.slice(1, 4).join(', '), lat: Number(r.lat), lng: Number(r.lon),
      country: r.address?.country ?? '', category: categoryByName(r.name ?? r.display_name) ?? guess(r.category ?? '', r.type ?? ''),
      area: AREA.test(r.addresstype ?? '') || (r.category === 'place' && AREA.test(r.type ?? '')) || (r.category === 'boundary' && (r.place_rank ?? 99) <= 16),
    }
  })
  // 앱이 아는 공항은 맨 위에, 같은 공항이 검색 결과에 또 나오면 빼낸다
  const known = searchAirports(q)
  return [...known, ...found.filter((f) => !known.some((k) => Math.abs(k.lat - f.lat) < 0.03 && Math.abs(k.lng - f.lng) < 0.03))]
}

/** 사진의 GPS 위치에 있는 가게·명소 이름을 찾는다 (AI가 사진을 못 읽을 때 쓴다) */
export async function reverseGeocode(lat: number, lng: number): Promise<GeoResult | null> {
  const u = new URL('https://nominatim.openstreetmap.org/reverse')
  u.search = new URLSearchParams({ format: 'jsonv2', lat: String(lat), lon: String(lng), zoom: '18', 'accept-language': `${lang},en`, namedetails: '1', addressdetails: '1' }).toString()
  const res = await fetch(u)
  if (!res.ok) return null
  const r = (await res.json()) as Row & { error?: string }
  if (r.error) return null
  const nd = r.namedetails ?? {}
  const parts = r.display_name.split(', ')
  const name = nd[`name:${lang}`] ?? nd['name:en'] ?? nd.int_name ?? r.name ?? parts[0]
  return { name, detail: parts.slice(1, 4).join(', '), lat, lng, country: r.address?.country ?? '', category: categoryByName(name) ?? guess(r.category ?? '', r.type ?? '') }
}

/** 화면 언어로 읽을 수 없는 이름인가 (한국어 화면에 한글이 없거나, 영어 화면에 라틴 문자가 아닌 글자가 있으면) */
export const needsLocalName = (name: string) => (lang === 'ko' ? !/[가-힣]/.test(name) : /[^\p{Script=Latin}\p{N}\p{P}\p{S}\s]/u.test(name))

/**
 * 검색 결과 이름을 화면 언어로 바꾼다. 지도에 한국어(영어) 이름이 없는 곳은 trj assistant에게 표기를 받아 쓰고,
 * 원래 이름은 local에 남긴다. AI를 쓸 수 없으면 그대로 돌려준다.
 */
export async function localizeResults(rows: GeoResult[], city?: string): Promise<GeoResult[]> {
  const idx = rows.map((r, i) => (!r.airport && needsLocalName(r.name) ? i : -1)).filter((i) => i >= 0)
  if (!idx.length) return rows
  const { aiLocalizeNames } = await import('./ai')
  const names = await aiLocalizeNames(idx.map((i) => rows[i].name), city).catch(() => null)
  if (!names) return rows
  const out = rows.slice()
  idx.forEach((i, k) => {
    const n = names[k]
    if (n && n !== rows[i].name && !needsLocalName(n)) out[i] = { ...rows[i], name: n, local: rows[i].local ?? rows[i].name }
  })
  return out
}
