import type { ViewStore } from './view'

/**
 * 한국 장소 검색 (/api/places): 카카오맵 키워드 검색.
 * OpenStreetMap에는 한국의 작은 가게·체육관(부산 '웨이브락' 클라이밍 같은 곳)이 거의 없어서, 한국에서는 이것을 함께 쓴다.
 * - KAKAO_REST_KEY(카카오 개발자 앱의 REST API 키)를 Cloudflare Secret으로 넣으면 켜진다. 없으면 빈 결과.
 * - 같은 검색어·위치는 KV(TRJ_VIEWS)에 하루 넣어 두고 다시 묻지 않는다.
 */
export interface PlacesEnv {
  TRJ_VIEWS?: ViewStore
  KAKAO_REST_KEY?: string
}
export interface PlacesResult { status: number; json: unknown }

export interface KPlace { name: string; detail: string; lat: number; lng: number; kind: string; group: string }

interface Doc { place_name: string; category_name?: string; category_group_code?: string; road_address_name?: string; address_name?: string; x: string; y: string }

const TTL = 60 * 60 * 24
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

export async function handlePlaces(body: unknown, env: PlacesEnv): Promise<PlacesResult> {
  const b = body as { q?: unknown; lat?: unknown; lng?: unknown }
  const q = typeof b?.q === 'string' ? b.q.trim().slice(0, 80) : ''
  if (q.length < 2) return { status: 400, json: { error: 'bad_request' } }
  const key = env.KAKAO_REST_KEY
  if (!key) return { status: 200, json: { places: [], off: true } }
  const lat = num(b.lat), lng = num(b.lng)
  const near = lat !== undefined && lng !== undefined && lat > 32 && lat < 40 && lng > 123 && lng < 133
  const cacheKey = `k1:${q.toLowerCase()}|${near ? `${lat!.toFixed(2)},${lng!.toFixed(2)}` : ''}`
  const kv = env.TRJ_VIEWS
  const hit = kv ? await kv.get(cacheKey).catch(() => null) : null
  if (hit) return { status: 200, json: { places: JSON.parse(hit) } }

  const u = new URL('https://dapi.kakao.com/v2/local/search/keyword.json')
  u.search = new URLSearchParams({ query: q, size: '15', sort: 'accuracy', ...(near ? { x: String(lng), y: String(lat) } : {}) }).toString()
  const res = await fetch(u, { headers: { Authorization: `KakaoAK ${key}` } })
  if (!res.ok) {
    // 카카오가 거절한 이유를 그대로 (예: 카카오맵 서비스를 켜지 않은 앱 → 403 'disabled OPEN_MAP_AND_LOCAL service')
    const why = await res.json().catch(() => ({})) as { msg?: string; message?: string; errorType?: string }
    return { status: 502, json: { error: 'upstream', code: res.status, message: why.message ?? why.msg ?? why.errorType ?? '' } }
  }
  const docs = ((await res.json()) as { documents?: Doc[] }).documents ?? []
  const places: KPlace[] = docs.map((d) => ({
    name: d.place_name,
    detail: d.road_address_name || d.address_name || '',
    lat: Number(d.y), lng: Number(d.x),
    kind: (d.category_name ?? '').split('>').map((s) => s.trim()).filter(Boolean).slice(-1)[0] ?? '',
    group: d.category_group_code ?? '',
  })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
  if (kv) await kv.put(cacheKey, JSON.stringify(places), { expirationTtl: TTL }).catch(() => undefined)
  return { status: 200, json: { places } }
}

/** 설정 확인 (GET /api/places?check): 키가 있는지, 카카오가 받아 주는지. 키 값은 보여 주지 않는다 */
export async function checkPlaces(env: PlacesEnv): Promise<PlacesResult> {
  if (!env.KAKAO_REST_KEY) return { status: 200, json: { key: false, hint: 'Cloudflare Pages 설정 → 변수 및 비밀에 KAKAO_REST_KEY를 넣고 다시 배포하세요' } }
  const r = await handlePlaces({ q: '부산역' }, { KAKAO_REST_KEY: env.KAKAO_REST_KEY })
  const j = r.json as { places?: unknown[]; code?: number; message?: string }
  if (r.status === 200) return { status: 200, json: { key: true, ok: true, sample: (j.places?.length ?? 0) } }
  return { status: 200, json: { key: true, ok: false, kakao: j.code, message: j.message,
    hint: j.code === 401 ? 'REST API 키가 맞지 않습니다. 카카오 개발자 사이트의 앱 키 → REST API 키를 다시 복사해 넣으세요'
      : j.code === 403 ? '카카오 개발자 사이트 → 내 애플리케이션 → 이 앱 → 제품 설정(또는 앱 설정)에서 카카오맵을 사용(ON)으로 바꾸세요'
      : '잠시 뒤 다시 확인하세요' } }
}
