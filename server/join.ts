import type { ViewStore } from './view'

/**
 * 링크로 참여 요청 (/api/join). 이메일 없이 받은 초대 링크를 연 사람이 자기 Google 계정으로 참여를 청하고,
 * 여행 주인의 앱이 그 이메일로 Drive 공유를 한 뒤 '공유함'으로 표시한다.
 *
 * - 요청하는 사람: 자기 Google 토큰을 보낸다. 서버가 Google에 물어 그 계정 이메일을 확인한다 (남의 이메일로 청할 수 없다).
 *   POST { fileId } (Authorization: Bearer <토큰>) → { status: 'pending' | 'shared' }
 * - 주인: 자기 토큰으로 그 파일의 주인인지 Google에 확인한 뒤에만 목록을 보고, 공유한 사람을 표시한다.
 *   POST { fileId, list: true } → { requests: [{ email, name }] }
 *   POST { fileId, done: [email…] } → { ok: true }   (허용해서 공유함)
 *   POST { fileId, deny: [email…] } → { ok: true }   (거절)
 * - 주인 앱이 Google 연결이 끊긴 때도 요청이 왔다는 건 알 수 있게, 개수만은 토큰 없이:
 *   POST { fileId, count: true } → { pending: n }  (이메일·이름은 주지 않는다)
 * - 요청은 KV(TRJ_VIEWS) `j1:<fileId>`에 30일 둔다. 한 파일에 20명까지.
 */
export interface JoinEnv { TRJ_VIEWS?: ViewStore }
export interface JoinResult { status: number; json: unknown }

interface Req { email: string; name?: string; at: number; shared?: number; denied?: number }
const TTL = 60 * 60 * 24 * 30
const MAX = 20
const API = 'https://www.googleapis.com/drive/v3'
const FILE_ID = /^[A-Za-z0-9_-]{10,100}$/

type Fetch = typeof fetch
async function whoIs(token: string, f: Fetch) {
  const r = await f(`${API}/about?fields=user(emailAddress,displayName)`, { headers: { Authorization: `Bearer ${token}` } })
  if (!r.ok) return null
  const u = ((await r.json()) as { user?: { emailAddress?: string; displayName?: string } }).user
  return u?.emailAddress ? { email: u.emailAddress.toLowerCase(), name: u.displayName } : null
}
async function owns(token: string, fileId: string, f: Fetch) {
  const r = await f(`${API}/files/${fileId}?fields=ownedByMe,capabilities(canShare)`, { headers: { Authorization: `Bearer ${token}` } })
  if (!r.ok) return false
  const j = (await r.json()) as { ownedByMe?: boolean; capabilities?: { canShare?: boolean } }
  return Boolean(j.ownedByMe && j.capabilities?.canShare !== false)
}

export async function handleJoin(body: unknown, auth: string | null, env: JoinEnv, f: Fetch = fetch): Promise<JoinResult> {
  const kv = env.TRJ_VIEWS
  if (!kv) return { status: 503, json: { error: 'no_store' } }
  const b = body as { fileId?: unknown; list?: unknown; done?: unknown }
  const fileId = typeof b?.fileId === 'string' ? b.fileId : ''
  const token = auth?.match(/^Bearer\s+(\S{20,4096})$/)?.[1]
  const key = `j1:${fileId}`
  const read = async (): Promise<Req[]> => { try { return JSON.parse((await kv.get(key)) ?? '[]') as Req[] } catch { return [] } }
  const open = (r: Req) => !r.shared && !r.denied
  if (FILE_ID.test(fileId) && (b as { count?: unknown }).count === true) return { status: 200, json: { pending: (await read()).filter(open).length } }
  if (!FILE_ID.test(fileId) || !token) return { status: 400, json: { error: 'bad_request' } }

  const deny = (b as { deny?: unknown }).deny
  if (b.list === true || Array.isArray(b.done) || Array.isArray(deny)) {
    if (!(await owns(token, fileId, f))) return { status: 403, json: { error: 'not_owner' } }
    const reqs = await read()
    const mark = async (list: unknown[], field: 'shared' | 'denied') => {
      const set = new Set(list.filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase()))
      const next = reqs.map((r) => (set.has(r.email) && open(r) ? { ...r, [field]: Date.now() } : r))
      await kv.put(key, JSON.stringify(next), { expirationTtl: TTL })
      return { status: 200, json: { ok: true } }
    }
    if (Array.isArray(b.done)) return mark(b.done, 'shared')
    if (Array.isArray(deny)) return mark(deny, 'denied')
    return { status: 200, json: { requests: reqs.filter(open).map((r) => ({ email: r.email, name: r.name, at: r.at })) } }
  }

  const me = await whoIs(token, f)
  if (!me) return { status: 401, json: { error: 'bad_token' } }
  const reqs = await read()
  const mine = reqs.find((r) => r.email === me.email)
  if (mine) return { status: 200, json: { status: mine.shared ? 'shared' : mine.denied ? 'denied' : 'pending', email: me.email } }
  if (reqs.length >= MAX) return { status: 429, json: { error: 'too_many' } }
  reqs.push({ email: me.email, name: me.name?.slice(0, 40), at: Date.now() })
  await kv.put(key, JSON.stringify(reqs), { expirationTtl: TTL })
  return { status: 200, json: { status: 'pending', email: me.email } }
}
