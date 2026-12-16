import { handleJoin } from '../server/join'
let fail = 0
const check = (n: string, ok: boolean, got?: unknown) => { if (!ok) { fail++; console.log('FAIL', n, JSON.stringify(got)) } }
const mem = new Map<string, string>()
const kv = { get: async (k: string) => mem.get(k) ?? null, put: async (k: string, v: string) => { mem.set(k, v) }, delete: async (k: string) => { mem.delete(k) } }
// 가짜 Google: 토큰마다 계정, owner-token만 파일 주인
const users: Record<string, { emailAddress: string; displayName: string }> = {
  'friend-token-aaaaaaaaaaaaaaaa': { emailAddress: 'Friend@Gmail.com', displayName: '친구' },
  'owner-token-aaaaaaaaaaaaaaaaa': { emailAddress: 'owner@gmail.com', displayName: '주인' },
}
const fake = (async (url: string, init?: RequestInit) => {
  const tok = String((init?.headers as Record<string, string>)?.Authorization ?? '').replace('Bearer ', '')
  if (url.includes('/about')) return users[tok] ? new Response(JSON.stringify({ user: users[tok] })) : new Response('{}', { status: 401 })
  if (url.includes('/files/')) return tok.startsWith('owner') ? new Response(JSON.stringify({ ownedByMe: true, capabilities: { canShare: true } })) : new Response(JSON.stringify({ ownedByMe: false }))
  return new Response('{}', { status: 404 })
}) as typeof fetch
const env = { TRJ_VIEWS: kv }
const F = '1AbCdEfGhIjKlMnOpQrStUv'
const B = (t: string) => `Bearer ${t}`

const r1 = await handleJoin({ fileId: F }, B('friend-token-aaaaaaaaaaaaaaaa'), env, fake)
check('친구가 요청 → pending, 이메일은 Google이 알려준 것(소문자)', r1.status === 200 && (r1.json as { status: string; email: string }).status === 'pending' && (r1.json as { email: string }).email === 'friend@gmail.com', r1)
const again = await handleJoin({ fileId: F }, B('friend-token-aaaaaaaaaaaaaaaa'), env, fake)
check('다시 요청해도 한 번만', JSON.parse(mem.get(`j1:${F}`)!).length === 1, again)
const bad = await handleJoin({ fileId: F }, B('stranger-token-aaaaaaaaaaaaa'), env, fake)
check('토큰이 가짜면 401', bad.status === 401, bad)
const notOwner = await handleJoin({ fileId: F, list: true }, B('friend-token-aaaaaaaaaaaaaaaa'), env, fake)
check('주인이 아니면 목록 못 봄', notOwner.status === 403, notOwner)
const list = await handleJoin({ fileId: F, list: true }, B('owner-token-aaaaaaaaaaaaaaaaa'), env, fake)
check('주인은 목록', JSON.stringify((list.json as { requests: { email: string; name: string }[] }).requests.map(({ email, name }) => ({ email, name }))) === JSON.stringify([{ email: 'friend@gmail.com', name: '친구' }]), list)
check('토큰 없이 개수만', JSON.stringify((await handleJoin({ fileId: F, count: true }, null, env, fake)).json) === '{"pending":1}')
const notOwnerDone = await handleJoin({ fileId: F, done: ['friend@gmail.com'] }, B('friend-token-aaaaaaaaaaaaaaaa'), env, fake)
check('주인이 아니면 공유 표시 못 함', notOwnerDone.status === 403, notOwnerDone)
await handleJoin({ fileId: F, done: ['FRIEND@gmail.com'] }, B('owner-token-aaaaaaaaaaaaaaaaa'), env, fake)
const st = await handleJoin({ fileId: F }, B('friend-token-aaaaaaaaaaaaaaaa'), env, fake)
check('공유 뒤 친구 상태 shared', (st.json as { status: string }).status === 'shared', st)
const list2 = await handleJoin({ fileId: F, list: true }, B('owner-token-aaaaaaaaaaaaaaaaa'), env, fake)
check('공유한 사람은 목록에서 빠짐', (list2.json as { requests: unknown[] }).requests.length === 0, list2)
check('잘못된 파일 id·토큰 없음 400', (await handleJoin({ fileId: '../x' }, B('friend-token-aaaaaaaaaaaaaaaa'), env, fake)).status === 400 && (await handleJoin({ fileId: F }, null, env, fake)).status === 400)
users['other-token-aaaaaaaaaaaaaaaaa'] = { emailAddress: 'spam@gmail.com', displayName: '모르는 사람' }
await handleJoin({ fileId: F }, B('other-token-aaaaaaaaaaaaaaaaa'), env, fake)
check('거절은 주인만', (await handleJoin({ fileId: F, deny: ['spam@gmail.com'] }, B('other-token-aaaaaaaaaaaaaaaaa'), env, fake)).status === 403)
await handleJoin({ fileId: F, deny: ['spam@gmail.com'] }, B('owner-token-aaaaaaaaaaaaaaaaa'), env, fake)
check('거절된 사람 상태 denied', ((await handleJoin({ fileId: F }, B('other-token-aaaaaaaaaaaaaaaaa'), env, fake)).json as { status: string }).status === 'denied')
check('거절 뒤 개수 0', JSON.stringify((await handleJoin({ fileId: F, count: true }, null, env, fake)).json) === '{"pending":0}')
console.log(fail ? `${fail}개 실패` : '모두 통과')
