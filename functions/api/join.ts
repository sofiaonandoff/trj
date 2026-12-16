import { handleJoin, type JoinEnv } from '../../server/join'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

/**
 * Cloudflare Pages Function: POST /api/join — 링크로 받은 초대의 참여 요청과 주인의 승인 표시.
 * 요청자·주인 모두 자기 Google 토큰을 보내고, 서버가 Google에 물어 확인한다. 요청은 KV(TRJ_VIEWS)에 30일.
 */
export const onRequestPost = async ({ request, env }: { request: Request; env: JoinEnv }) => {
  const origin = request.headers.get('Origin')
  if (origin && new URL(origin).host !== new URL(request.url).host) return json(403, { error: 'forbidden' })
  let body: unknown
  try { body = await request.json() } catch { return json(400, { error: 'bad_request' }) }
  const r = await handleJoin(body, request.headers.get('Authorization'), env)
  return json(r.status, r.json)
}
