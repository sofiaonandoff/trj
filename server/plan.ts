/**
 * AI 일정 추천의 서버 쪽 본체. Gemini API 키는 여기(서버 환경 변수)에만 있고 브라우저로 나가지 않는다.
 * Cloudflare Pages Function(functions/api/plan.ts)과 로컬 개발 서버(vite.config.ts)가 같은 코드를 쓴다.
 */
export interface PlanEnv {
  GEMINI_API_KEY?: string
  /** 기본 모델을 바꾸고 싶을 때 */
  GEMINI_MODEL?: string
  /** 테스트용: Gemini 대신 부를 주소 */
  GEMINI_API_BASE?: string
  /** Cloudflare Workers AI (Pages 설정 → Bindings, 변수 이름 AI). 일정표 읽기에서 Gemini가 막히면 쓴다 */
  AI?: { run: (model: string, input: object) => Promise<unknown> }
}
export interface PlanResult { status: number; json: unknown }

const CATEGORIES = ['sight', 'food', 'cafe', 'shop', 'nature', 'culture', 'relax', 'night', 'stay'] as const
const PACE = { slow: '2 to 3', normal: 'about 4', full: '5 or 6' } as const
/** 앞에서부터 시도한다. 모델 이름이 바뀌어 없어졌으면 다음 것으로 넘어간다 */
const MODELS = ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3-flash-preview', 'gemini-2.5-flash', 'gemini-2.5-flash-lite']
const MAX_DAYS = 14

const PLACE = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    lat: { type: 'number' },
    lng: { type: 'number' },
    category: { type: 'string', enum: [...CATEGORIES] },
    start: { type: 'string', description: 'Start time, 24-hour HH:MM' },
    duration: { type: 'integer', description: 'Minutes spent there' },
    cost_krw: { type: 'integer', description: 'Estimated cost per person in Korean won, 0 if free' },
    note: { type: 'string', description: 'One short practical tip' },
  },
  required: ['name', 'lat', 'lng', 'category', 'start', 'duration', 'cost_krw', 'note'],
}
const TRIP_SCHEMA = {
  type: 'object',
  properties: { days: { type: 'array', items: { type: 'object', properties: { items: { type: 'array', items: PLACE } }, required: ['items'] } } },
  required: ['days'],
}
/* 여행사 일정표 읽기 (mode: 'itinerary'): 받은 글을 날짜별 일정·숙소·항공편으로 */
const IT_ITEM = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'Short name of the place or activity, as written (e.g. 샤마렐 헬기투어, 카젤라 파크, 돌핀투어, 포트루이스 시내 관광)' },
    category: { type: 'string', enum: [...CATEGORIES, 'move'] },
    time: { type: 'string', description: '24-hour HH:MM start or pickup time if the document gives one (earliest of a range), else empty' },
    duration: { type: 'integer', description: 'Minutes, from the document if given (e.g. pickup 07:00, ends 16:00 → 540), else a sensible estimate' },
    note: { type: 'string', description: 'Practical details from the document in one or two short lines: pickup window, what is included, conditions, options to choose. Empty if none' },
    lat: { type: 'number', description: 'Real latitude if this is a real known place, else 0' },
    lng: { type: 'number', description: 'Real longitude if this is a real known place, else 0' },
  },
  required: ['name', 'category', 'time', 'duration', 'note', 'lat', 'lng'],
}
const ITINERARY_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Short trip title, e.g. 모리셔스 허니문 8박' },
    currency: { type: 'string', description: 'ISO 4217 currency code of the destination country, e.g. MUR' },
    legs: {
      type: 'array', description: 'Destinations in visiting order. Usually one per country or main city/area; do not include the home airport or a pure transit airport.',
      items: { type: 'object', properties: { city: { type: 'string' }, country: { type: 'string' }, lat: { type: 'number' }, lng: { type: 'number' }, start: { type: 'string' }, end: { type: 'string' } }, required: ['city', 'country', 'lat', 'lng', 'start', 'end'] },
    },
    days: {
      type: 'array', description: 'Every day of the trip from departure to return, in order',
      items: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD' }, items: { type: 'array', items: IT_ITEM } }, required: ['date', 'items'] },
    },
    stays: {
      type: 'array', description: 'Hotels/resorts with check-in and check-out dates (check-out is the morning they leave)',
      items: { type: 'object', properties: {
        name: { type: 'string' }, checkIn: { type: 'string' }, checkOut: { type: 'string' },
        note: { type: 'string', description: 'Room type, board, perks, or the hotel options to choose from when the document has not fixed the hotel' },
        lat: { type: 'number' }, lng: { type: 'number' },
      }, required: ['name', 'checkIn', 'checkOut', 'note', 'lat', 'lng'] },
    },
    flights: {
      type: 'array', description: 'Flight legs. Use IATA airport codes (ICN, DXB, MRU). Leave flightNo, times empty if not given',
      items: { type: 'object', properties: { flightNo: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, depDate: { type: 'string' }, depTime: { type: 'string' }, arrDate: { type: 'string' }, arrTime: { type: 'string' } }, required: ['flightNo', 'from', 'to', 'depDate', 'depTime', 'arrDate', 'arrTime'] },
    },
    choices: {
      type: 'array', description: 'Places where the document offers alternatives the traveler must pick (e.g. package A has hotel X, package B has hotel Y for the same nights; or a tour with "A or B 택1"). Empty if none.',
      items: { type: 'object', properties: {
        kind: { type: 'string', enum: ['stay', 'item'] },
        date: { type: 'string', description: 'stay: its checkIn date; item: the day date' },
        current: { type: 'string', description: 'The name you used for that stay or item in stays/days' },
        question: { type: 'string', description: 'Short question, e.g. 10/28–30 서부 리조트' },
        options: { type: 'array', items: { type: 'object', properties: { name: { type: 'string', description: 'Hotel or place name only' }, note: { type: 'string', description: 'Room type, board, price or extra cost from the document' } }, required: ['name', 'note'] } },
      }, required: ['kind', 'date', 'current', 'question', 'options'] },
    },
  },
  required: ['title', 'currency', 'legs', 'days', 'stays', 'flights', 'choices'],
}
const MORE_SCHEMA = { type: 'object', properties: { items: { type: 'array', items: PLACE } }, required: ['items'] }
const TEXTS_SCHEMA = { type: 'object', properties: { texts: { type: 'array', items: { type: 'string' } } }, required: ['texts'] }
const NAMES_SCHEMA = { type: 'object', properties: { names: { type: 'array', items: { type: 'string' } } }, required: ['names'] }
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

function common(lang: string) {
  const language = lang === 'en' ? 'English' : 'Korean'
  return [
    'Rules:',
    '- Use only real, well-known places that exist and are open to visitors. Never invent a place.',
    '- lat and lng are the real coordinates of the place in decimal degrees, as precise as you know them.',
    `- "name" is the place name as it is usually written in ${language}. "note" is one practical tip in ${language}, under 60 characters.`,
    '- "start" is a realistic 24-hour HH:MM start time that leaves time to travel from the previous stop.',
    '- "cost_krw" is the estimated cost per person in Korean won (0 if free).',
  ].join('\n')
}


type Built = { prompt: string; schema: object }
function buildPrompt(b: Record<string, unknown>): Built | { error: string } {
  const lang = b.lang === 'en' ? 'en' : 'ko'
  // 함께 쓰는 여행의 글(장소 이름·메모·지출 이름·준비물)을 보는 사람의 화면 언어로 옮긴다
  if (b.mode === 'texts') {
    const texts = Array.isArray(b.texts) ? b.texts.map((x) => str(x, 300)).filter(Boolean).slice(0, 40) : []
    if (!texts.length) return { error: 'bad_request' }
    const language = lang === 'en' ? 'English' : 'Korean'
    return {
      schema: TEXTS_SCHEMA,
      prompt: [
        `Translate each text from a shared travel itinerary into natural ${language}. They are place names, tour titles, notes, expense names and packing items.`,
        lang === 'ko' ? 'For place names use the common Korean name or a natural Hangul transliteration.' : 'For place names use the common English name or a standard romanization.',
        'Keep numbers, dates, times, prices, booking codes, flight numbers, URLs and emoji exactly as they are. Keep line breaks. If a text is already in that language, return it unchanged.',
        `Return "texts" with exactly ${texts.length} strings in the same order.`,
        ...texts.map((n, i) => `${i + 1}. ${JSON.stringify(n)}`),
      ].join('\n'),
    }
  }
  if (b.mode === 'itinerary') {
    const text = str(b.text, 24000)
    if (text.length < 40) return { error: 'bad_request' }
    const year = num(b.year)
    const language = lang === 'en' ? 'English' : 'Korean'
    return {
      schema: ITINERARY_SCHEMA,
      prompt: [
        'Below is a travel itinerary or quote that a travel agency made (it may be extracted from a PDF or a photo, with broken line breaks).',
        'Turn it into a trip plan. Use only what the document says; do not add places, tours or hotels it does not mention.',
        year ? `Dates without a year are in ${year} (a trip that crosses New Year continues into the next year).` : 'Use the year written in the document.',
        '- days: every day from departure to return, with the date. Put each activity, tour, transfer and sight of that day as an item, in order.',
        '  Free days ("전일 자유일정") need no item. Do not make items for meals, hotel names, "체크아웃/체크인", or general notes.',
        '  Airport departures and arrivals with no flight number are items with category "move" (e.g. "인천국제공항 출발").',
        '- If a tour lists a pickup window and end time, use the earliest pickup as time and the span as duration; put the window and conditions in note.',
        '- stays: each hotel with the nights it is used. If the document leaves a hotel to be chosen (e.g. "서부 선택 호텔") and lists the options elsewhere, use a short name like "서부 리조트 (선택)" and list the options in note.',
        '- flights: only legs between airports; give IATA codes. Leave times empty if the document has none.',
        '- choices: when the document offers alternatives (two price packages that differ only in one hotel, or "A or B 택1" for a tour), list them so the traveler can pick. Do not pick for them.',
        '- legs: the destination(s) the traveler stays in, with the dates spent there (from arrival day to departure day).',
        `- Write names and notes in ${language}, keeping well-known names as the document writes them.`,
        '- lat/lng: real coordinates for real places you know (hotels, parks, towns); 0 if unknown.',
        'Return JSON only.',
        '--- document ---',
        text,
      ].join('\n'),
    }
  }
  if (b.mode === 'names') {
    const names = Array.isArray(b.names) ? b.names.map((x) => str(x, 120)).filter(Boolean).slice(0, 12) : []
    if (!names.length) return { error: 'bad_request' }
    const language = lang === 'en' ? 'English' : 'Korean'
    return {
      schema: NAMES_SCHEMA,
      prompt: [
        `Write each place name the way it is usually written in ${language}${str(b.city, 80) ? ` (the places are in or near ${str(b.city, 80)})` : ''}.`,
        lang === 'ko' ? 'Use the common Korean name or a natural Hangul transliteration. Keep brand names that Koreans write in Latin letters as they are.' : 'Use the common English name or a standard romanization.',
        `Return "names" with exactly ${names.length} strings in the same order.`,
        ...names.map((n, i) => `${i + 1}. ${n}`),
      ].join('\n'),
    }
  }
  const city = str(b.city, 80)
  if (!city) return { error: 'bad_request' }
  const where = [city, str(b.country, 60)].filter(Boolean).join(', ')
  const interests = Array.isArray(b.interests) ? b.interests.filter((x): x is string => CATEGORIES.includes(x as never)) : []
  const arrive = str(b.arrive, 120)
  const depart = str(b.depart, 120)
  const exclude = Array.isArray(b.exclude) ? b.exclude.map((x) => str(x, 80)).filter(Boolean).slice(0, 60) : []

  if (b.mode === 'more') {
    const near = b.near as { lat?: unknown; lng?: unknown } | undefined
    const at = near && num(near.lat) !== undefined && num(near.lng) !== undefined ? ` near latitude ${num(near.lat)}, longitude ${num(near.lng)}` : ''
    return {
      schema: MORE_SCHEMA,
      prompt: [
        `Suggest 5 more places to visit in ${where}${at}, closest first, for a traveler's day plan. Keep each note very short.`,
        interests.length ? `Prefer these kinds of places: ${interests.join(', ')}.` : '',
        exclude.length ? `Do not suggest any of these, they are already in the plan: ${exclude.join('; ')}.` : '',
        common(lang),
        'Return JSON only.',
      ].filter(Boolean).join('\n'),
    }
  }

  if (!isDate(b.start) || !isDate(b.end)) return { error: 'bad_request' }
  const days = Math.round((Date.parse(b.end) - Date.parse(b.start)) / 86400000) + 1
  if (!(days >= 1)) return { error: 'bad_request' }
  if (days > MAX_DAYS) return { error: 'too_long' }
  const pace = PACE[(b.pace as keyof typeof PACE) in PACE ? (b.pace as keyof typeof PACE) : 'normal']
  return {
    schema: TRIP_SCHEMA,
    prompt: [
      `Plan a ${days}-day trip to ${where}, from ${b.start} to ${b.end}.`,
      `Pace: ${pace} places per day.`,
      interests.length ? `The traveler especially wants: ${interests.join(', ')}. Still include the essential sights.` : '',
      `Return exactly ${days} days in "days", in date order.`,
      '- Put places that are close to each other on the same day, and order each day to avoid backtracking.',
      arrive ? `- Day 1: the traveler arrives ${arrive.startsWith('from ') ? `${arrive} (ground or domestic transfer)` : `at ${arrive}`} and can start around 14:00. Begin with places close to that arrival point or on the way into the city, then move toward the center. Keep day 1 light.` : '',
      depart && days > 1 ? `- Last day: the traveler leaves from ${depart}. Use places near ${depart} or on the way there, and finish by 15:00.` : '',
      !arrive && days > 1 ? '- Day 1 starts in the morning.' : '',
      exclude.length ? `- Do not include any of these, they are already planned: ${exclude.join('; ')}.` : '',
      '- Include places to eat at sensible meal times when food is among the interests.',
      '- Do not repeat a place.',
      common(lang),
      'Return JSON only.',
    ].filter(Boolean).join('\n'),
  }
}

/** Interactions API 응답에서 모델이 쓴 글을 꺼낸다 (응답 형식 개정 전후를 모두 받는다) */
function outputText(data: Record<string, unknown>): string | undefined {
  type Part = { type?: string; text?: string }
  const steps = Array.isArray(data.steps) ? (data.steps as { type?: string; content?: Part[] }[]) : []
  for (let i = steps.length - 1; i >= 0; i--) {
    const text = steps[i].content?.find((c) => c.type === 'text' && c.text)?.text
    if (text) return text
  }
  const outputs = Array.isArray(data.outputs) ? (data.outputs as Part[]) : []
  return outputs.find((o) => o.type === 'text' && o.text)?.text ?? (typeof data.output_text === 'string' ? data.output_text : undefined)
}

/**
 * 일정표 읽기의 두 번째 AI: Cloudflare Workers AI. 한국어를 잘 읽는 모델부터 (Llama는 한국어가 약했다)
 * - Gemma 4 26B (Gemini 3 연구 기반, 문맥 256K)
 * - Qwen3 30B (다국어)
 * - Gemma 3 12B (이 앱의 번역에 쓰는 모델)
 * JSON 모양을 지정해 받되, 모델이 그 옵션을 받지 않으면 글로 JSON만 달라고 다시 묻는다
 */
const WORKERS_MODELS = ['@cf/google/gemma-4-26b-a4b-it', '@cf/qwen/qwen3-30b-a3b-fp8', '@cf/google/gemma-3-12b-it']
const WORKERS_BUDGET = 60_000

/** Workers AI 응답에서 JSON을 꺼낸다 (response 글·객체, OpenAI 형식 choices, 생각 단계 <think> 떼기) */
function workersJson(r: unknown): object | null {
  const x = r as { response?: unknown; choices?: { message?: { content?: unknown } }[] }
  const out = x?.response ?? x?.choices?.[0]?.message?.content
  if (out && typeof out === 'object') return out as object
  if (typeof out !== 'string') return null
  const text = out.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^[\s\S]*?```(?:json)?\s*/, (m) => (m.includes('```') ? '' : m)).replace(/\s*```[\s\S]*$/, '')
  const a = text.indexOf('{'), b = text.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  try { return JSON.parse(text.slice(a, b + 1)) } catch { return null }
}

async function withWorkersAi(ai: NonNullable<PlanEnv['AI']>, built: Built): Promise<PlanResult | null> {
  const began = Date.now()
  const system = 'You turn travel agency itineraries (often in Korean) into JSON. Keep Korean names exactly as written. Reply with one JSON object only.'
  for (const model of WORKERS_MODELS) {
    for (const structured of [true, false]) {
      const left = WORKERS_BUDGET - (Date.now() - began)
      if (left < 5_000) return null
      const input = {
        messages: [{ role: 'system', content: system }, { role: 'user', content: structured ? built.prompt : `${built.prompt}\n\nReturn only a JSON object with exactly these fields: ${JSON.stringify(built.schema)}` }],
        max_tokens: 8192, temperature: 0.1,
        ...(structured ? { response_format: { type: 'json_schema', json_schema: built.schema } } : {}),
      }
      try {
        const r = await Promise.race([ai.run(model, input), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), Math.min(45_000, left)))])
        const out = workersJson(r)
        if (out && Array.isArray((out as { days?: unknown }).days)) return { status: 200, json: { ...out, model: `workers-ai:${model}` } }
      } catch { /* 다음 방법으로 */ }
    }
  }
  return null
}

export async function handlePlan(body: unknown, env: PlanEnv): Promise<PlanResult> {
  if (!body || typeof body !== 'object') return { status: 400, json: { error: 'bad_request' } }
  const built = buildPrompt(body as Record<string, unknown>)
  if ('error' in built) return { status: 400, json: { error: built.error } }
  const itinerary = (body as Record<string, unknown>).mode === 'itinerary'
  if (!env.GEMINI_API_KEY) {
    // Gemini 키가 없어도 일정표 읽기는 Workers AI로 해 본다
    const w = itinerary && env.AI ? await withWorkersAi(env.AI, built) : null
    return w ?? { status: 503, json: { error: 'not_configured' } }
  }
  const r = await withGemini(built, body as Record<string, unknown>, env)
  // 일정표 읽기: Gemini가 한도·붐빔·시간 초과로 막히면 Workers AI로
  if (r.status !== 200 && itinerary && env.AI) return (await withWorkersAi(env.AI, built)) ?? r
  return r
}

async function withGemini(built: Built, body: Record<string, unknown>, env: PlanEnv & { GEMINI_API_KEY?: string }): Promise<PlanResult> {
  if (!env.GEMINI_API_KEY) return { status: 503, json: { error: 'not_configured' } }

  const base = env.GEMINI_API_BASE ?? 'https://generativelanguage.googleapis.com'
  const models = env.GEMINI_MODEL ? [env.GEMINI_MODEL, ...MODELS.filter((m) => m !== env.GEMINI_MODEL)] : MODELS
  let last = { status: 502, detail: 'no response' }
  let busyCount = 0
  let quotaCount = 0
  // 추가 추천은 빨라야 하므로 생각 단계를 거의 생략하고, 일정 전체는 조금만 생각하게 한다
  const mode = (body as Record<string, unknown>).mode
  const quick = mode === 'more' || mode === 'names' || mode === 'texts'
  // 일정표 읽기는 글이 길어 조금 더 기다린다
  const perTry = mode === 'names' ? 10_000 : quick ? 20_000 : mode === 'itinerary' ? 50_000 : 45_000
  const budget = mode === 'names' ? 15_000 : mode === 'texts' ? 25_000 : quick ? 34_000 : mode === 'itinerary' ? (env.AI ? 80_000 : 110_000) : 85_000
  const began = Date.now()
  for (const model of models) {
    const remaining = budget - (Date.now() - began)
    if (remaining < 4_000) { last = { status: 504, detail: 'time budget' }; break }
    // 2.x 모델은 thinking_level을 받지 않는다
    const generation_config = model.startsWith('gemini-2') ? undefined : { thinking_level: quick ? 'minimal' : 'low' }
    let res: Response
    try {
      res = await fetch(`${base}/v1beta/interactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body: JSON.stringify({
          model, generation_config,
          input: built.prompt, response_format: { type: 'text', mime_type: 'application/json', schema: built.schema } }),
        signal: AbortSignal.timeout(Math.min(perTry, remaining)),
      })
    } catch (e) {
      // 한 모델이 너무 오래 걸리면 다음 모델로 넘어간다
      if ((e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError') { last = { status: 504, detail: `${model} timed out` }; busyCount++; continue }
      return { status: 502, json: { error: 'upstream', detail: (e as Error).message } }
    }
    if (res.ok) {
      const text = outputText((await res.json()) as Record<string, unknown>)
      try {
        const parsed = JSON.parse((text ?? '').replace(/^```(?:json)?\s*|\s*```$/g, ''))
        return { status: 200, json: { ...parsed, model } }
      } catch {
        return { status: 502, json: { error: 'bad_output' } }
      }
    }
    const detail = await res.text().then((t) => { try { return (JSON.parse(t) as { error?: { message?: string } }).error?.message ?? t } catch { return t } }).catch(() => '')
    last = { status: res.status, detail: detail.slice(0, 300) }
    // 모델이 없거나(404) 일시적으로 붐비면(503·500, high demand) 다음 모델로 넘어간다.
    // 무료 한도는 모델마다 따로 있으므로 한도 초과(429)도 다음 모델로 넘어간다. 키 문제(401·403)는 바로 알린다
    const missing = res.status === 404 || (res.status === 400 && /model/i.test(detail))
    const busy = res.status === 503 || res.status === 500 || /high demand|overloaded|unavailable/i.test(detail)
    if (res.status === 429) { quotaCount++; continue }
    if (missing) continue
    if (busy) { busyCount++; await new Promise((r) => setTimeout(r, 400)); continue }
    break
  }
  // 모든 모델이 한도를 넘었거나, 한도 초과 뒤 남은 모델이 없었으면 한도 초과로 알린다
  if (quotaCount && last.status !== 401 && last.status !== 403 && last.status !== 504) last = { ...last, status: 429 }
  const error = last.status === 401 || last.status === 403 ? 'auth' : last.status === 429 ? 'quota' : last.status === 504 ? 'timeout' : busyCount ? 'busy' : 'upstream'
  return { status: last.status === 429 ? 429 : 502, json: { error, detail: last.detail } }
}
