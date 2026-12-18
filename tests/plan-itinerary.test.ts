// 일정표 읽기: Gemini가 막히면 Cloudflare Workers AI로
import { handlePlan } from '../server/plan'
let fail = 0
const check = (n: string, ok: boolean, got?: unknown) => { if (!ok) { fail++; console.log('FAIL', n, JSON.stringify(got)) } }
const text = '1일차 10/24 인천 출발\n2일차 10/25 모리셔스 도착 호텔: 세인트레지스\n3일차 10/26 자유일정 호텔: 세인트레지스'
const body = { mode: 'itinerary', text, year: 2027, lang: 'ko' }
const plan = { title: '모리셔스', currency: 'MUR', legs: [], days: [{ date: '2027-10-24', items: [] }], stays: [], flights: [], choices: [] }
const calls: string[] = []
const ai = { run: async (model: string, input: { response_format?: { type: string } }) => { calls.push(model + ':' + input.response_format?.type); return { response: plan } } }

// Gemini 키 없음 → Workers AI
let r = await handlePlan(body, { AI: ai })
check('키가 없어도 Workers AI로 읽기', r.status === 200 && String((r.json as { model: string }).model).startsWith('workers-ai:') && calls[0] === '@cf/google/gemma-4-26b-a4b-it:json_schema', [r, calls])
// Gemini 한도 초과(429) → Workers AI
const realFetch = globalThis.fetch
globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: 'quota' } }), { status: 429 })) as typeof fetch
r = await handlePlan(body, { GEMINI_API_KEY: 'k', AI: ai })
check('Gemini 한도 초과면 Workers AI', r.status === 200 && String((r.json as { model: string }).model).startsWith('workers-ai:'), r)
// Workers AI도 실패 → Gemini의 실패 이유 그대로 (앱이 규칙으로 읽는다)
r = await handlePlan(body, { GEMINI_API_KEY: 'k', AI: { run: async () => { throw new Error("JSON Mode couldn't be met") } } })
check('둘 다 막히면 quota 오류', r.status === 429 && (r.json as { error: string }).error === 'quota', r)
// 다른 기능(AI 일정 추천)은 Workers AI로 넘기지 않는다
calls.length = 0
r = await handlePlan({ mode: 'more', city: '방콕', lang: 'ko' }, { GEMINI_API_KEY: 'k', AI: ai })
check('일정표 읽기만 Workers AI로', calls.length === 0 && r.status === 429, [r, calls])
globalThis.fetch = realFetch
// 모델이 JSON 옵션을 받지 않으면 글로 다시 묻고, 첫 모델이 안 되면 다음 모델 (생각 단계·코드 블록·OpenAI 형식 응답도 읽는다)
calls.length = 0
const picky = { run: async (model: string, input: { response_format?: { type: string } }) => {
  calls.push(model + ':' + (input.response_format?.type ?? 'text'))
  if (model.includes('gemma-4')) throw new Error('model busy')
  if (input.response_format) throw new Error('response_format not supported')
  return { choices: [{ message: { content: '<think>읽는 중</think>\n```json\n' + JSON.stringify(plan) + '\n```' } }] }
} }
r = await handlePlan(body, { AI: picky })
check('Gemma 4 실패 → Qwen3 (JSON 옵션 거절 → 글로)', r.status === 200 && (r.json as { model: string }).model === 'workers-ai:@cf/qwen/qwen3-30b-a3b-fp8'
  && calls.join() === '@cf/google/gemma-4-26b-a4b-it:json_schema,@cf/google/gemma-4-26b-a4b-it:text,@cf/qwen/qwen3-30b-a3b-fp8:json_schema,@cf/qwen/qwen3-30b-a3b-fp8:text', [r, calls])
console.log(fail ? `${fail}개 실패` : '모두 통과')
