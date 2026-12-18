import type { OcrLine } from './receipt'
import { despaceCJK } from './ocr'

/**
 * 예약 확인서 PDF에서 글자 줄을 뽑는다 (JOMO parse.ts의 pdfToText를 줄 단위·글자 크기까지 받게 고침).
 * pdf.js는 필요할 때만 불러오고, 파일은 기기 밖으로 나가지 않는다.
 */
export async function pdfLines(file: Blob, maxPages = 5): Promise<OcrLine[]> {
  const pdfjs = await import('pdfjs-dist')
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
  const out: OcrLine[] = []
  let offset = 0
  for (let i = 1; i <= Math.min(doc.numPages, maxPages); i++) {
    const page = await doc.getPage(i)
    const height = page.getViewport({ scale: 1 }).height
    const content = await page.getTextContent()
    let text = '', size = 0, top = 0
    const flush = () => { if (text.trim()) out.push({ text: despaceCJK(text.replace(/\s+/g, ' ').trim()), height: size, top: offset + top }); text = ''; size = 0 }
    for (const item of content.items) {
      if (!('str' in item)) continue
      const h = Math.abs(item.transform[3]) || Math.abs(item.height)
      if (!text) top = height - item.transform[5]
      text += item.str + (item.hasEOL ? '' : ' ')
      size = Math.max(size, h)
      if (item.hasEOL) flush()
    }
    flush()
    offset += height
  }
  // 문서 전체에서 깨진 받침이 여럿 보이면 모든 줄을 되돌린다
  return brokenHangul(out.map((l) => l.text).join('\n')) ? out.map((l) => ({ ...l, text: fixHangul(l.text, true) })) : out
}

/**
 * 글꼴 정보가 어긋난 한국어 PDF에서 받침이 다른 글자로 나온다 (여행사 견적서: 일정→읷정, 인천→읶천, 신랑→싞랑, 많이→맋이).
 * 늘 받침 ㄴ이 ㄲ으로, ㄹ이 ㄳ으로 (ㄶ도 ㄳ으로) 틀린다. 그런 글자가 여럿 보이는 문서에서만 되돌린다
 * (밖·볶·닦처럼 ㄲ 받침이 맞는 낱말은 그대로)
 */
const REAL_GG = new Set('밖볶닦섞깎묶겪엮꺾낚뽂닦솎'.split(''))
const jong = (c: string) => { const n = c.charCodeAt(0) - 0xac00; return n >= 0 && n < 11172 ? n % 28 : -1 }
/** 이 글에 깨진 받침이 여럿 있나 (일·인·신·출·분·만·환이 ㄲ·ㄳ 받침으로) */
export const brokenHangul = (s: string) => (s.match(/[읷읶싞춗붂맊홖]/g) ?? []).length >= 3
export function fixHangul(s: string, force = false): string {
  if (!force && !brokenHangul(s)) return s
  return s.replace(/[가-힣]/g, (c) => {
    const j = jong(c)
    if (j === 2 && !REAL_GG.has(c)) return String.fromCharCode(c.charCodeAt(0) + 2) // ㄲ → ㄴ
    if (j === 3) return c === '맋' ? '많' : String.fromCharCode(c.charCodeAt(0) + 5) // ㄳ → ㄹ
    return c
  })
}
