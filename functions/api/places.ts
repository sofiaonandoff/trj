import { checkPlaces, handlePlaces, type PlacesEnv } from '../../server/places'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

/**
 * Cloudflare Pages Function: POST /api/places — 한국 장소 검색 (카카오맵).
 * KAKAO_REST_KEY Secret이 있어야 켜진다. 결과는 KV(TRJ_VIEWS)에 하루 둔다.
 */
export const onRequestPost = async ({ request, env }: { request: Request; env: PlacesEnv }) => {
  const origin = request.headers.get('Origin')
  if (origin && new URL(origin).host !== new URL(request.url).host) return json(403, { error: 'forbidden' })
  let body: unknown
  try { body = await request.json() } catch { return json(400, { error: 'bad_request' }) }
  const r = await handlePlaces(body, env)
  return json(r.status, r.json)
}

/** GET /api/places?check — 카카오 검색 설정이 됐는지 브라우저에서 바로 확인 */
export const onRequestGet = async ({ env }: { env: PlacesEnv }) => {
  const r = await checkPlaces(env)
  return json(r.status, r.json)
}
