import { lang, tr } from '../i18n'
import { useSyncExternalStore } from 'react'
import { MEMBER_COLORS, useStore } from '../store'
import { uid } from './util'
import type { DriveLink, Trip } from '../types'
import { mergeTrips, sameContent, shared } from './merge'
import { viewOf } from './share'
import { getPhoto, putPhoto, removePhoto, setRemotePhotoFetcher } from './photos'
import { dismissed, groupByTrip, pickCanonical, removable, type TripFile } from './driveFiles'

/**
 * Google Drive 동기화. 서버 없이 브라우저가 사용자의 Drive에 직접 읽고 쓴다.
 * 권한은 drive.file: TRJ가 만든 파일과, 사용자가 직접 골라 준 파일에만 접근한다.
 */
const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined
const API_KEY = import.meta.env.VITE_GOOGLE_API_KEY as string | undefined
const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const API = 'https://www.googleapis.com/drive/v3'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3'
const FOLDER_NAME = 'TRJ'
const FOLDER_MIME = 'application/vnd.google-apps.folder'
/** 클라이언트 ID 앞의 숫자가 Google Cloud 프로젝트 번호(= Picker의 App ID) */
const APP_ID = CLIENT_ID?.split('-')[0]

export const driveConfigured = Boolean(CLIENT_ID)
/** 공유받은 여행을 열려면 Google Picker가 필요하고, Picker에는 API 키가 필요하다 */
export const sharingConfigured = Boolean(CLIENT_ID && API_KEY)

/* ── 상태 ── */
export type DriveStatus =
  | { kind: 'off' }
  | { kind: 'idle'; lastSync?: number }
  | { kind: 'syncing' }
  | { kind: 'reconnect'; pending: number } // 로그인 만료: 사용자가 버튼을 눌러야 한다
  | { kind: 'offline' }
  | { kind: 'error'; message: string }

let status: DriveStatus = { kind: 'off' }
const listeners = new Set<() => void>()
const setStatus = (s: DriveStatus) => { status = s; listeners.forEach((f) => f()) }
export const useDriveStatus = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => status)

interface Meta { connected: boolean; folderId?: string; photoFolderId?: string; lastSync?: number }
const META_KEY = 'trj-drive-v1'
const getMeta = (): Meta => { try { return JSON.parse(localStorage.getItem(META_KEY) ?? '') as Meta } catch { return { connected: false } } }
const setMeta = (patch: Partial<Meta>) => localStorage.setItem(META_KEY, JSON.stringify({ ...getMeta(), ...patch }))

const store = () => useStore.getState()
const stampOf = (t: Trip) => t.updatedAt ?? t.createdAt
const isPending = (t: Trip) => !t.drive?.syncedAt || stampOf(t) > t.drive.syncedAt
const pendingCount = () => store().trips.filter(isPending).length

/* ── 로그인 (Google Identity Services). 토큰은 보안상 메모리에만 둔다 ── */
interface TokenResponse { access_token?: string; expires_in?: number; error?: string }
interface TokenClient { requestAccessToken: (o?: { prompt?: string }) => void }
type Gis = { accounts: { oauth2: {
  initTokenClient: (c: { client_id: string; scope: string; callback: (r: TokenResponse) => void; error_callback?: (e?: { type?: string }) => void }) => TokenClient
  revoke: (token: string, done?: () => void) => void
} } }
const gis = () => (window as unknown as { google?: Gis }).google

/*
 * Google 접근 토큰 (한 시간짜리, Drive의 이 앱 파일만). 기기에 기억해 두어 앱을 다시 열거나 링크로 들어와도
 * 한 시간 안이면 다시 연결하지 않고 바로 최신 내용을 받는다. 토큰을 다시 받으려면 버튼을 눌러야 해서(팝업)다.
 */
const TOKEN_KEY = 'trj-gtoken'
let token: { value: string; expiresAt: number } | null = (() => {
  try { const t = JSON.parse(localStorage.getItem(TOKEN_KEY) ?? 'null') as { value: string; expiresAt: number } | null; return t && t.expiresAt > Date.now() ? t : null } catch { return null }
})()
function setToken(t: typeof token) {
  token = t
  try { if (t) localStorage.setItem(TOKEN_KEY, JSON.stringify(t)); else localStorage.removeItem(TOKEN_KEY) } catch { /* 저장 못 하면 이번 실행에서만 */ }
}
let gisPromise: Promise<void> | null = null

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = src; s.async = true
    s.onload = () => resolve()
    s.onerror = () => reject(new Error(tr('Google 화면을 불러오지 못했습니다. 연결을 확인하세요')))
    document.head.appendChild(s)
  })
}
function loadGis() {
  if (gis()?.accounts?.oauth2) return Promise.resolve()
  gisPromise ??= loadScript('https://accounts.google.com/gsi/client').catch((e) => { gisPromise = null; throw e })
  return gisPromise
}

export const tokenValid = () => Boolean(token) && token!.expiresAt - Date.now() > 60_000

/** 로그인 창이 결과 없이 닫힘: 사용자가 닫았거나, Google이 '액세스 차단됨'을 보여 준 경우 (앱이 테스트 중이면 등록된 사람만 로그인된다) */
export class SignInClosed extends Error {}

/** 팝업이 열리므로 사용자가 버튼을 눌렀을 때만 부른다 */
async function requestToken(selectAccount = false): Promise<string> {
  if (!CLIENT_ID) throw new Error(tr('Google 클라이언트 ID가 설정되지 않았습니다 (.env.local의 VITE_GOOGLE_CLIENT_ID)'))
  await loadGis()
  return new Promise((resolve, reject) => {
    const client = gis()!.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID, scope: SCOPE,
      callback: (r) => {
        if (r.error || !r.access_token) return reject(new Error(tr('Google 연결을 취소했습니다')))
        setToken({ value: r.access_token, expiresAt: Date.now() + (r.expires_in ?? 3600) * 1000 })
        resolve(r.access_token)
      },
      error_callback: (e) => {
        if (e?.type === 'popup_failed_to_open') return reject(new Error(tr('브라우저가 Google 로그인 창을 막았습니다. 버튼을 한 번 더 누르고, 팝업을 열지 물으면 허용하세요')))
        // 창이 닫힌 신호가 로그인 결과보다 먼저 올 수 있어 잠깐 기다린다 (결과가 오면 그쪽이 먼저 끝낸다)
        setTimeout(() => reject(new SignInClosed(tr('Google 로그인이 끝나기 전에 창이 닫혔습니다'))), 1500)
      },
    })
    client.requestAccessToken({ prompt: selectAccount ? 'select_account' : '' })
  })
}

/** Google 로그인 스크립트를 미리 받아 둔다. 버튼을 누른 순간 팝업을 바로 띄우기 위해서다 */
export const preloadGoogle = () => { if (CLIENT_ID) loadGis().catch(() => undefined) }

/** 로그인이 되어 있지 않으면 로그인 창을 띄운다. 사용자가 버튼을 누른 직후에 불러야 팝업이 막히지 않는다 */
export async function ensureToken() {
  if (!tokenValid()) await requestToken()
  setMeta({ connected: true })
}

class AuthError extends Error {}

async function api(url: string, init: RequestInit = {}): Promise<Response> {
  if (!tokenValid()) throw new AuthError(tr('로그인이 만료되었습니다'))
  const res = await fetch(url, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token!.value}` } })
  if (res.status === 401) { setToken(null); throw new AuthError(tr('로그인이 만료되었습니다')) }
  return res
}

/* ── 연결 ── */
/** 앱을 열 때: 전에 연결해 두었다면 '다시 연결' 상태로 둔다 */
/** 주인 앱이 열려 있는 동안 링크로 들어온 참여 요청을 처리한다 (1분마다, 화면이 보일 때) */
let joinTimer: ReturnType<typeof setInterval> | undefined
function watchJoins() {
  if (joinTimer || typeof window === 'undefined') return
  joinTimer = setInterval(() => { if (document.visibilityState === 'visible') void processJoins() }, 60_000)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void processJoins() })
}

export function initDrive() {
  if (!CLIENT_ID || !getMeta().connected) return
  watchJoins()
  if (!tokenValid()) { preloadGoogle(); void processJoins(); return setStatus({ kind: 'reconnect', pending: pendingCount() }) }
  setStatus({ kind: 'idle', lastSync: getMeta().lastSync })
  // 기억해 둔 토큰이 아직 쓸 만하면 열자마자 동행의 변경을 받는다
  void syncNow({ pull: true }).then(() => Promise.all([reattachQuiet(), processJoins()])).catch(() => undefined)
}

export async function connectDrive() {
  await requestToken()
  setMeta({ connected: true })
  await ensureFolder()
  setStatus({ kind: 'idle', lastSync: getMeta().lastSync })
  await syncNow({ pull: true })
  await reattachShared()
  watchJoins(); void processJoins()
}

export function disconnectDrive() {
  if (token) gis()?.accounts.oauth2.revoke(token.value)
  setToken(null)
  setMeta({ connected: false })
  setStatus({ kind: 'off' })
}

/* ── Drive 파일 ── */
async function ensureFolder(): Promise<string> {
  const meta = getMeta()
  if (meta.folderId) {
    const r = await api(`${API}/files/${meta.folderId}?fields=id,trashed`)
    if (r.ok && !(await r.json()).trashed) return meta.folderId
  }
  const q = encodeURIComponent(`name='${FOLDER_NAME}' and mimeType='${FOLDER_MIME}' and trashed=false`)
  const found = await api(`${API}/files?q=${q}&fields=files(id)&spaces=drive`)
  let id = found.ok ? ((await found.json()).files as { id: string }[])[0]?.id : undefined
  if (!id) {
    const r = await api(`${API}/files?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME }) })
    if (!r.ok) throw new Error(tr('Drive에 TRJ 폴더를 만들지 못했습니다'))
    id = (await r.json()).id as string
  }
  setMeta({ folderId: id })
  return id
}

type Uploaded = { id: string; version?: string }
async function upload(method: 'POST' | 'PATCH', url: string, metadata: object, body: string): Promise<Uploaded> {
  const start = await api(`${url}?uploadType=resumable&fields=id,version`, {
    method, headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/json' }, body: JSON.stringify(metadata),
  })
  if (!start.ok) throw Object.assign(new Error(tr('Drive에 올리지 못했습니다')), { status: start.status })
  const location = start.headers.get('Location')
  if (!location) throw new Error(tr('Drive에서 업로드 주소를 받지 못했습니다'))
  const put = await api(location, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body })
  if (!put.ok) throw Object.assign(new Error(tr('Drive에 올리지 못했습니다')), { status: put.status })
  return (await put.json()) as Uploaded
}

interface RemoteMeta { id: string; version?: string; modifiedTime?: string; trashed?: boolean; shared?: boolean; ownedByMe?: boolean; lastModifyingUser?: { displayName?: string; me?: boolean } }
/** 파일 정보. 없거나 접근 권한이 없으면 null */
async function remoteMeta(fileId: string): Promise<RemoteMeta | null> {
  const r = await api(`${API}/files/${fileId}?fields=id,version,modifiedTime,trashed,shared,ownedByMe,lastModifyingUser(displayName,me)`)
  if (r.status === 403 || r.status === 404) return null
  if (!r.ok) throw new Error(tr('Drive에서 파일 정보를 받지 못했습니다'))
  return r.json()
}

function parseTrip(text: string): Trip {
  const t = JSON.parse(text) as Trip
  if (!t || !t.id || !Array.isArray(t.days)) throw new Error(tr('TRJ 여행 파일이 아닙니다'))
  return t
}
async function download(fileId: string): Promise<Trip> {
  const r = await api(`${API}/files/${fileId}?alt=media`)
  if (!r.ok) throw new Error(tr('Drive에서 여행 파일을 받지 못했습니다'))
  return parseTrip(await r.text())
}

const lostAccess = (t: Trip) => store().patchDrive(t.id, { error: tr('지금 Google 계정으로는 이 여행을 열 수 없습니다. 초대받은 계정으로 다시 열거나, 주인에게 다시 초대를 요청하세요'), noAccess: true })

/** 이 기기의 여행을 Drive에 올린다. 파일이 없으면 TRJ 폴더에 새로 만든다 */
async function push(tripId: string, fileId?: string) {
  const t = store().trips.find((x) => x.id === tripId)
  if (!t) return
  const snapshot = stampOf(t)
  const body = JSON.stringify(shared(t))
  const name = `${t.title || tr('여행')}.trj.json`
  let res: Uploaded | undefined
  if (fileId) {
    try { res = await upload('PATCH', `${UPLOAD}/files/${fileId}`, { name }, body) } catch (e) {
      const st = (e as { status?: number }).status
      if (e instanceof AuthError || (st !== 403 && st !== 404)) throw e
    }
  }
  if (!res) {
    if (t.drive?.role === 'editor') return lostAccess(t)
    res = await upload('POST', `${UPLOAD}/files`, { name, parents: [await ensureFolder()], appProperties: { trjTripId: t.id } }, body)
  }
  store().patchDrive(tripId, { fileId: res.id, version: res.version, syncedAt: snapshot, error: undefined })
}

/** 받은 사본을 이 기기의 여행과 합쳐 저장한다 */
function mergeIntoLocal(remote: Trip, link: Partial<DriveLink>) {
  const local = store().trips.find((x) => x.id === remote.id)
  const merged = local ? mergeTrips(local, remote) : { ...remote }
  merged.drive = { ...local?.drive, ...link }
  const differsFromRemote = !sameContent(merged, remote)
  if (!differsFromRemote) merged.drive.syncedAt = stampOf(merged)
  store().put(merged)
  return { merged, differsFromRemote }
}

/* ── 기기마다 따로 생긴 파일 합치기 ── */
/*
 * 같은 여행이 Drive에 여러 파일로 있을 수 있다: 다른 기기가 이 여행의 파일을 모른 채 새로 올렸거나,
 * 예전 버전에서 기기마다 따로 만든 경우. 같은 여행 id(trjTripId)의 파일을 모두 받아 한 여행으로 합치고,
 * 모든 기기·동행이 같은 파일(pickCanonical)을 쓰게 한 뒤, 내가 만든 공유되지 않은 사본은 휴지통으로 옮긴다.
 */
const FILE_FIELDS = 'id,version,createdTime,modifiedTime,shared,ownedByMe,appProperties'
const trash = (fileId: string) => api(`${API}/files/${fileId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) })

async function findTripFiles(tripId: string): Promise<TripFile[]> {
  const q = encodeURIComponent(`appProperties has { key='trjTripId' and value='${tripId.replace(/'/g, '')}' } and trashed=false`)
  const r = await api(`${API}/files?q=${q}&spaces=drive&pageSize=50&fields=files(${FILE_FIELDS})`)
  return r.ok ? ((await r.json()).files as TripFile[]) : []
}

/** 이 앱이 볼 수 있는 모든 여행 파일 (내가 만든 것 + 초대받아 연 것) */
async function listTripFiles(): Promise<TripFile[]> {
  const q = encodeURIComponent(`mimeType='application/json' and trashed=false`)
  const out: TripFile[] = []
  let page: string | undefined
  for (let i = 0; i < 5; i++) {
    const r = await api(`${API}/files?q=${q}&spaces=drive&pageSize=200&fields=nextPageToken,files(${FILE_FIELDS})${page ? `&pageToken=${page}` : ''}`)
    if (!r.ok) break
    const j = (await r.json()) as { files: TripFile[]; nextPageToken?: string }
    out.push(...j.files)
    if (!(page = j.nextPageToken)) break
  }
  return out
}

/** 같은 여행의 파일들을 합쳐 이 기기에 두고 원본 파일에 잇는다. 합치거나 다시 이었으면 true */
async function consolidate(tripId: string, known?: TripFile[]): Promise<boolean> {
  const t = store().trips.find((x) => x.id === tripId)
  const files = [...(known ?? await findTripFiles(tripId))]
  // 초대받아 연 파일은 검색에 안 나올 수도 있어 따로 확인한다
  const linked = t?.drive?.fileId
  if (linked && !files.some((f) => f.id === linked)) { const m = await remoteMeta(linked); if (m && !m.trashed) files.push(m) }
  if (!files.length) return false
  const c = pickCanonical(files, linked, t?.drive?.role)
  if (files.length === 1 && linked === c.id) return false

  let merged: Trip | undefined = t
  for (const f of files) {
    const remote = await download(f.id).catch(() => null)
    if (remote?.id === tripId) merged = merged ? mergeTrips(merged, remote) : { ...remote }
  }
  if (!merged) return false
  const role = c.shared ? (c.ownedByMe === false ? 'editor' : 'owner') : t?.drive?.role
  // 원본 하나뿐이고 이 기기에 없던 여행이면 받은 그대로라 다시 올릴 필요가 없다
  const fresh = !t && files.length === 1
  merged.drive = { ...t?.drive, fileId: c.id, version: fresh ? c.version : undefined, syncedAt: fresh ? (merged.updatedAt ?? merged.createdAt) : undefined, error: undefined, ...(role ? { role } : {}) }
  store().put(merged)
  await Promise.allSettled(removable(files, c).map((f) => trash(f.id)))
  return true
}

/** 다른 기기에서 만든 여행을 이 기기로 가져오고, 여러 파일로 나뉜 여행을 합친다 (몇 분에 한 번) */
let lastDiscover = 0
async function discover() {
  if (Date.now() - lastDiscover < 5 * 60_000) return 0
  lastDiscover = Date.now()
  const skip = new Set(dismissed())
  let n = 0
  for (const [tripId, files] of groupByTrip(await listTripFiles())) {
    const local = store().trips.find((x) => x.id === tripId)
    if (!local && skip.has(tripId)) continue
    if (local && files.length < 2 && (!local.drive?.fileId || files[0].id === local.drive.fileId)) continue
    if (await consolidate(tripId, files)) { n++; checked.add(tripId) }
  }
  return n
}
/** 이번 실행에서 이미 합쳐 본 여행 */
const checked = new Set<string>()

/** 여행 하나를 Drive와 맞춘다: Drive 쪽이 바뀌었으면 받아서 합치고, 이 기기에만 있는 변경은 올린다 */
async function syncTrip(tripId: string) {
  // 처음 맞출 때, 그리고 이 기기가 파일을 모를 때는 같은 여행의 다른 파일이 있는지 먼저 본다
  const before = store().trips.find((x) => x.id === tripId)
  if (before && (!checked.has(tripId) || !before.drive?.fileId)) { checked.add(tripId); await consolidate(tripId) }
  const t = store().trips.find((x) => x.id === tripId)
  if (!t) return
  if (!t.drive?.fileId) { await push(tripId); return publishView(tripId) }
  const meta = await remoteMeta(t.drive.fileId)
  if (!meta || meta.trashed) return t.drive.role === 'editor' ? lostAccess(t) : push(tripId)
  let needUpload = isPending(t)
  if (meta.version !== t.drive.version) {
    const byOther = meta.lastModifyingUser && !meta.lastModifyingUser.me
    const { differsFromRemote } = mergeIntoLocal(await download(t.drive.fileId), {
      version: meta.version, error: undefined,
      ...(byOther ? { modifiedBy: meta.lastModifyingUser?.displayName, modifiedAt: meta.modifiedTime } : {}),
    })
    needUpload = differsFromRemote
  }
  if (needUpload) await push(tripId, t.drive.fileId)
  await publishView(tripId)
}

/* ── 자동 동기화 ── */
let timer: ReturnType<typeof setTimeout> | undefined
let running = false

/** 바뀐 여행을 잠시 모았다가 올린다 */
export function scheduleSync(delay = 3000) {
  if (!CLIENT_ID || !getMeta().connected) return
  clearTimeout(timer)
  timer = setTimeout(() => { void syncNow() }, delay)
}

/** pull: 바뀐 것이 없어도 함께 편집 중인 여행은 Drive 쪽 변경을 확인한다 */
export async function syncNow(opts: { pull?: boolean } = {}) {
  if (running) return scheduleSync()
  const meta = getMeta()
  if (!meta.connected) return
  const trips = store().trips
  const pending = trips.filter(isPending)
  // 내 다른 기기에서 고친 것도 받아야 하므로 Drive에 있는 여행은 모두 확인한다
  const watched = opts.pull ? trips.filter((t) => t.drive?.fileId && !isPending(t)) : []
  if (!tokenValid()) return setStatus({ kind: 'reconnect', pending: pending.length })
  if (!navigator.onLine) return setStatus({ kind: 'offline' })
  const photosWaiting = localPhotoCount() > 0
  if (!pending.length && !watched.length && !photosWaiting && !opts.pull) return setStatus({ kind: 'idle', lastSync: meta.lastSync })
  running = true
  if (pending.length) setStatus({ kind: 'syncing' })
  try {
    if (opts.pull) await discover()
    for (const t of [...pending, ...watched]) if (store().trips.some((x) => x.id === t.id)) await syncTrip(t.id)
    if (photosWaiting) await backupPhotos()
    // 사진 백업으로 여행이 바뀌었으면(사진 키가 Drive 것으로 바뀜) 그것도 올린다
    for (const t of store().trips.filter(isPending)) await syncTrip(t.id)
    const now = Date.now()
    setMeta({ lastSync: now })
    setStatus({ kind: 'idle', lastSync: now })
  } catch (e) {
    if (e instanceof AuthError) setStatus({ kind: 'reconnect', pending: pendingCount() })
    else if (!navigator.onLine) setStatus({ kind: 'offline' })
    else setStatus({ kind: 'error', message: (e as Error).message })
  } finally { running = false }
}

export async function reconnectDrive() {
  await requestToken()
  setStatus({ kind: 'idle', lastSync: getMeta().lastSync })
  await syncNow({ pull: true })
  await reattachShared()
  watchJoins(); void processJoins()
}

/**
 * 초대받은 여행을 지금 로그인한 계정으로 다시 잇는다.
 * 동행의 이메일이 바뀌면 예전 계정은 권한을 잃고, 새 계정은 그 파일을 한 번 골라야(파일 선택 창) 앱이 열 수 있다.
 * 로그인하거나 계정을 바꾼 직후에 부른다: 지금 계정으로 열 수 없는 초대받은 여행마다 파일 선택 창을 띄우고,
 * 고르면 Drive의 최신 내용을 받아 합친다. 고르지 않으면(다른 계정의 여행 등) 그대로 둔다.
 */
const NO_ASK = 'trj-reattach-skip'
const noAsk = (): string[] => { try { return JSON.parse(localStorage.getItem(NO_ASK) ?? '[]') as string[] } catch { return [] } }
const setNoAsk = (v: string[]) => { try { localStorage.setItem(NO_ASK, JSON.stringify(v.slice(-100))) } catch { /* 저장 공간 없음 */ } }
export async function reattachShared(only?: string): Promise<number> {
  let n = 0
  for (const t of store().trips.filter((x) => x.drive?.role === 'editor' && x.drive.fileId && (!only || x.id === only))) {
    const fileId = t.drive!.fileId!
    const meta = await remoteMeta(fileId).catch(() => null)
    if (meta && !meta.trashed) {
      // 열 수 있는데 예전 '권한 없음' 표시가 남아 있으면 지우고 최신 내용을 받는다
      if (t.drive?.noAccess || t.drive?.error) { await openSharedTrip(fileId).catch(() => null); n++ }
      continue
    }
    if (!sharingConfigured) continue
    // 이 계정으로 이 여행 파일 고르기를 한 번 닫았으면 다시 묻지 않는다 (다른 계정의 여행일 수 있다)
    const who = (await whoAmI().catch(() => null)) ?? ''
    const skip = `${t.id}|${who}`
    if (!only && noAsk().includes(skip)) { lostAccess(t); continue }
    if (await pickSharedFile(fileId)) { if (await openSharedTrip(fileId).catch(() => null)) n++ }
    else { lostAccess(t); if (!only) setNoAsk([...noAsk(), skip]) }
  }
  return n
}

/** 로그인이 살아 있고 지금 계정으로 열리는 파일이면 버튼 없이 연다 (예전 초대 링크로 들어온 경우). 못 열면 null */
export async function openSharedQuiet(fileId: string): Promise<string | null> {
  if (!tokenValid()) return null
  const meta = await remoteMeta(fileId).catch(() => null)
  return meta && !meta.trashed ? openSharedTrip(fileId).catch(() => null) : null
}

/** 버튼 없이 할 수 있는 만큼만: 지금 계정으로 열리는데 '권한 없음' 표시가 남은 초대 여행을 최신으로 (파일 선택 창은 띄우지 않는다) */
async function reattachQuiet() {
  for (const t of store().trips.filter((x) => x.drive?.role === 'editor' && x.drive.fileId && (x.drive.noAccess || x.drive.error))) {
    const meta = await remoteMeta(t.drive!.fileId!).catch(() => null)
    if (meta && !meta.trashed) await openSharedTrip(t.drive!.fileId!).catch(() => null)
  }
}

/** 이 여행을 다른(초대받은) Google 계정으로 다시 연다: 계정 고르기 → 파일 고르기 → 최신 내용 받기 */
export async function reopenWithAccount(tripId: string): Promise<boolean> {
  const t = store().trips.find((x) => x.id === tripId)
  if (!t?.drive?.fileId) return false
  const id = await openSharedTrip(t.drive.fileId, true)
  return Boolean(id)
}

/* ── Drive에서 되살리기 ── */
export interface Backup { id: string; name: string; modifiedTime: string; tripId?: string }

export async function listBackups(): Promise<Backup[]> {
  if (!tokenValid()) await requestToken()
  const q = encodeURIComponent(`'${await ensureFolder()}' in parents and trashed=false`)
  const r = await api(`${API}/files?q=${q}&orderBy=modifiedTime desc&pageSize=100&fields=files(id,name,modifiedTime,appProperties)`)
  if (!r.ok) throw new Error(tr('Drive 목록을 받지 못했습니다'))
  const files = (await r.json()).files as { id: string; name: string; modifiedTime: string; appProperties?: { trjTripId?: string } }[]
  return files.filter((f) => !f.name.endsWith('.trj-view.json')).map((f) => ({ id: f.id, name: f.name.replace(/\.trj\.json$/, ''), modifiedTime: f.modifiedTime, tripId: f.appProperties?.trjTripId }))
}

export async function restoreBackup(fileId: string): Promise<string> {
  if (!tokenValid()) await requestToken()
  setMeta({ connected: true })
  const meta = await remoteMeta(fileId)
  // 다른 사람과 함께 쓰던 파일이면 되살린 뒤에도 계속 서로의 변경을 주고받는다
  const role = meta?.shared ? (meta.ownedByMe === false ? 'editor' : 'owner') : undefined
  const { merged } = mergeIntoLocal(await download(fileId), { fileId, version: meta?.version, ...(role ? { role } : {}) })
  scheduleSync(1000)
  return merged.id
}

/* ── 함께 편집 ── */
/** 여행을 Drive에 올리고 이 기기를 주인으로 표시한다. 초대 링크에 쓸 파일 id를 돌려준다 */
export async function startSharing(tripId: string): Promise<string> {
  if (!tokenValid()) await requestToken()
  setMeta({ connected: true })
  await syncTrip(tripId)
  const t = store().trips.find((x) => x.id === tripId)
  if (!t?.drive?.fileId) throw new Error(tr('Drive에 올리지 못했습니다'))
  if (!t.drive.role) {
    store().patchDrive(tripId, { role: 'owner' })
    for (const k of tripPhotoKeys(t)) if (k.startsWith('drive:')) await openToCompanions(k.slice(6))
  }
  setStatus({ kind: 'idle', lastSync: Date.now() })
  return t.drive.fileId
}

/* ── 로그인 없이 보는 링크 ── */
/*
 * 여행 파일 자체를 공개하면 지출·이메일까지 보이므로, 일정만 담은 보기 파일(.trj-view.json)을 따로 만들어
 * '링크가 있는 누구나 보기'로 연다. 여행이 Drive와 맞춰질 때마다 보기 파일도 새로 올린다.
 * 받는 사람은 로그인 없이 API 키로 그 파일을 받는다 (사진과 같은 방법).
 */
export const viewLink = (viewFileId: string) => `${location.origin}${location.pathname}#/view/${viewFileId}`

async function publishView(tripId: string) {
  const t = store().trips.find((x) => x.id === tripId)
  const v = t?.drive?.view
  if (!t || !v || t.drive?.role === 'editor') return
  const body = JSON.stringify(viewOf(t))
  if (body === v.sent) return
  try {
    await upload('PATCH', `${UPLOAD}/files/${v.fileId}`, { name: `${t.title || tr('여행')}.trj-view.json` }, body)
    store().patchDrive(tripId, { view: { fileId: v.fileId, sent: body } })
  } catch (e) {
    // 보기 파일을 누가 지웠으면 링크를 끈 것으로 본다
    const st = (e as { status?: number }).status
    if (st === 404) store().patchDrive(tripId, { view: undefined })
    else if (e instanceof AuthError) throw e
  }
}

/** 보기 링크를 켠다 (처음 한 번 Google 로그인). 보기 파일 id를 돌려준다 */
export async function startViewLink(tripId: string): Promise<string> {
  await ensureToken()
  setStatus({ kind: 'syncing' })
  try {
    await syncTrip(tripId)
    const t = store().trips.find((x) => x.id === tripId)
    if (!t?.drive?.fileId) throw new Error(tr('Drive에 올리지 못했습니다'))
    if (t.drive.view) return t.drive.view.fileId
    const body = JSON.stringify(viewOf(t))
    const res = await upload('POST', `${UPLOAD}/files`, { name: `${t.title || tr('여행')}.trj-view.json`, parents: [await ensureFolder()], appProperties: { trjViewOf: t.id } }, body)
    const r = await api(`${API}/files/${res.id}/permissions?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'anyone', role: 'reader' }) })
    if (!r.ok) throw new Error(tr('보기 링크를 열지 못했습니다'))
    store().patchDrive(tripId, { view: { fileId: res.id, sent: body } })
    return res.id
  } finally { setStatus({ kind: 'idle', lastSync: Date.now() }) }
}

/** 보기 링크를 끈다: 보기 파일을 지워서, 전에 보낸 링크도 더는 열리지 않는다 */
export async function stopViewLink(tripId: string) {
  const v = store().trips.find((x) => x.id === tripId)?.drive?.view
  if (!v) return
  await ensureToken()
  const r = await api(`${API}/files/${v.fileId}`, { method: 'DELETE' })
  if (!r.ok && r.status !== 404) throw new Error(tr('보기 링크를 끄지 못했습니다'))
  store().patchDrive(tripId, { view: undefined })
}

/** 받는 사람: 로그인 없이 보기 파일을 받는다. 없거나 꺼졌으면 null */
export async function fetchView(viewFileId: string): Promise<Trip | null> {
  if (!API_KEY) throw new Error(tr('이 앱에는 Google API 키가 설정되어 있지 않습니다'))
  const r = await fetch(`${API}/files/${encodeURIComponent(viewFileId)}?alt=media&key=${API_KEY}`, { cache: 'no-store' })
  if (r.status === 404 || r.status === 403) return null
  if (!r.ok) throw new Error(tr('일정을 받지 못했습니다. 잠시 뒤 다시 열어 보세요'))
  const t = JSON.parse(await r.text()) as Trip
  return t && Array.isArray(t.days) && t.title ? t : null
}

export interface Editor { id: string; role: string; email?: string; name?: string }

export async function listEditors(fileId: string): Promise<Editor[]> {
  const r = await api(`${API}/files/${fileId}/permissions?fields=permissions(id,type,role,emailAddress,displayName)`)
  if (!r.ok) return []
  const list = (await r.json()).permissions as { id: string; type: string; role: string; emailAddress?: string; displayName?: string }[]
  return list.filter((p) => p.type === 'user').map((p) => ({ id: p.id, role: p.role, email: p.emailAddress, name: p.displayName }))
}

/**
 * 내가 만든 여행 파일과 그 여행의 사진을 Drive 휴지통으로 옮긴다 (Drive에서 30일 안에 되살릴 수 있다).
 * 다른 사람이 만든 함께 편집 여행은 건드리지 않는다. 파일을 옮겼으면 true.
 */
export async function trashTrip(t: Trip): Promise<boolean> {
  const id = t.drive?.fileId
  if (!id || t.drive?.role === 'editor') return false
  await ensureToken()
  const trash = (fileId: string) => api(`${API}/files/${fileId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) })
  const r = await trash(id)
  if (!r.ok && r.status !== 404) throw new Error(tr('Drive 파일을 지우지 못했습니다'))
  // 사진은 여행마다 따로 올린 파일이라 함께 옮긴다 (실패해도 여행 삭제는 계속한다)
  const photos = tripPhotoKeys(t).filter((k) => k.startsWith('drive:')).map((k) => k.slice(6))
  await Promise.allSettled(photos.map(trash))
  return true
}

/**
 * 이메일 주인에게 편집 권한을 준다. Google의 공유 알림 메일은 보내지 않는다:
 * 그 메일은 여행 파일(.json)을 크게 보여 줘서 trj 링크 대신 파일을 열게 만든다. 초대장은 trj가 따로 보낸다 (invite.ts).
 * Google 계정이 아닌 주소처럼 Google이 알림을 꼭 보내야 하는 경우에만 알림 메일로 보낸다.
 * 알림 메일이 갔으면 notified가 true.
 */
export async function inviteByEmail(fileId: string, email: string, message: string): Promise<{ notified: boolean }> {
  const post = (notify: boolean) => api(`${API}/files/${fileId}/permissions?${new URLSearchParams({ sendNotificationEmail: String(notify), ...(notify ? { emailMessage: message } : {}), fields: 'id' })}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'user', role: 'writer', emailAddress: email.trim() }),
  })
  let r = await post(false)
  if (r.ok) return { notified: false }
  // 알림 없이는 공유할 수 없는 주소 (Google 계정이 아닌 이메일 등)
  const detail = await r.text().catch(() => '')
  if ((r.status === 400 || r.status === 403) && /notif|invalidSharingRequest|not a google account|no google account/i.test(detail)) {
    r = await post(true)
    if (r.ok) return { notified: true }
  }
  throw new Error(tr('초대하지 못했습니다. Google 계정 이메일이 맞는지 확인하세요'))
}

/* ── 링크로 참여 (이메일 없이 받은 초대 링크) ── */
const joinApi = async (body: object) => {
  const r = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token!.value}` }, body: JSON.stringify(body) })
  return { ok: r.ok, status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, unknown> }
}

/** 초대받는 사람: 지금 Google 계정으로 참여를 청한다 (서버가 Google에 물어 이메일을 확인). 'shared'면 주인이 공유를 마친 것 */
export async function requestJoin(fileId: string): Promise<{ status: 'pending' | 'shared' | 'denied'; email?: string }> {
  if (!tokenValid()) await requestToken()
  const r = await joinApi({ fileId })
  if (!r.ok) throw new Error(r.status === 429 ? tr('참여 요청이 너무 많습니다. 여행 주인에게 이메일로 초대해 달라고 하세요') : tr('참여 요청을 보내지 못했습니다. 잠시 뒤 다시 해 보세요'))
  return { status: r.json.status === 'shared' || r.json.status === 'denied' ? r.json.status : 'pending', email: r.json.email as string | undefined }
}

/**
 * 주인: 동행 목록에 이메일이 있는데 Drive 편집 권한이 없는 사람에게 권한을 준다.
 * 동행 이메일을 Google 연결이 끊긴 때나 다른 기기에서 고치면 목록만 바뀌고 공유가 안 돼,
 * 그 사람에게 '문서가 없습니다'가 나왔다. 여행마다 3분에 한 번만 확인한다.
 */
const sharedCheck = new Map<string, number>()
async function shareMissing(tripId: string, fileId: string) {
  if (Date.now() - (sharedCheck.get(fileId) ?? 0) < 180_000) return
  sharedCheck.set(fileId, Date.now())
  const t = store().trips.find((x) => x.id === tripId)
  const want = [...new Set((t?.members ?? []).map((m) => m.email?.trim().toLowerCase()).filter((e): e is string => Boolean(e && /^\S+@\S+\.\S+$/.test(e))))]
  if (!want.length) return
  const r = await api(`${API}/files/${fileId}/permissions?fields=permissions(type,emailAddress)`)
  if (!r.ok) return
  const have = new Set(((await r.json()).permissions as { type: string; emailAddress?: string }[]).filter((p) => p.type === 'user').map((p) => p.emailAddress?.toLowerCase()))
  for (const e of want.filter((x) => !have.has(x))) await inviteByEmail(fileId, e, '').catch(() => undefined)
}

/* 링크 참여 요청: 주인이 '허용'을 눌러야 공유한다. 여행 id → 요청 (Google 연결이 끊겼으면 개수만) */
export interface JoinRequest { email: string; name?: string; at?: number }
export interface JoinState { requests?: JoinRequest[]; count: number }
let joinState: Record<string, JoinState> = {}
const joinListeners = new Set<() => void>()
const setJoinState = (next: Record<string, JoinState>) => { joinState = next; joinListeners.forEach((l) => l()) }
/** 이 여행에 들어온 참여 요청 (주인 화면에서 쓴다) */
export const useJoinRequests = (tripId: string): JoinState | undefined =>
  useSyncExternalStore((l) => { joinListeners.add(l); return () => joinListeners.delete(l) }, () => joinState[tripId])

type JoinNote = (who: string[], tripTitle: string, tripId: string) => void
let onJoinRequest: JoinNote | undefined
/** 새 참여 요청이 왔을 때 화면에 알릴 함수 (App에서 토스트로) */
export const setJoinNotifier = (f: JoinNote) => { onJoinRequest = f }
const seenJoin = new Set<string>()
let joining = false
/** 주인: 내 여행마다 링크 참여 요청을 받아 둔다. 로그인이 끊겼으면 개수만 (서버가 이메일은 주지 않는다) */
export async function processJoins() {
  if (joining || !navigator.onLine) return
  joining = true
  try {
    const next: Record<string, JoinState> = {}
    for (const t of store().trips.filter((x) => x.drive?.role === 'owner' && x.drive.fileId)) {
      const fileId = t.drive!.fileId!
      if (tokenValid()) {
        await shareMissing(t.id, fileId).catch(() => undefined)
        const r = await joinApi({ fileId, list: true }).catch(() => null)
        const reqs = (r?.ok ? (r.json.requests as JoinRequest[] | undefined) : undefined) ?? []
        if (reqs.length) next[t.id] = { requests: reqs, count: reqs.length }
        const fresh = reqs.filter((q) => !seenJoin.has(`${t.id}:${q.email}`))
        fresh.forEach((q) => seenJoin.add(`${t.id}:${q.email}`))
        if (fresh.length) onJoinRequest?.(fresh.map((q) => q.name?.trim() || q.email), t.title, t.id)
      } else {
        const r = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileId, count: true }) }).then((x) => x.json()).catch(() => null) as { pending?: number } | null
        if (r?.pending) next[t.id] = { count: r.pending }
      }
    }
    setJoinState(next)
  } finally { joining = false }
}

/** 주인: 참여 요청을 허용한다 → 그 이메일로 편집 권한을 주고 동행에 넣는다 (같은 이름의 이메일 없는 동행이 있으면 그 사람에게 붙인다) */
export async function approveJoin(tripId: string, q: JoinRequest) {
  await ensureToken()
  const t = store().trips.find((x) => x.id === tripId)
  const fileId = t?.drive?.fileId
  if (!t || !fileId) throw new Error(tr('여행 파일을 찾지 못했습니다'))
  await inviteByEmail(fileId, q.email, '')
  const label = q.name?.trim() || q.email.split('@')[0]
  store().mutate(t.id, (x) => {
    if (x.members.some((m) => m.email?.toLowerCase() === q.email)) return
    const byName = x.members.find((m) => !m.email && m.name.trim().toLowerCase() === label.toLowerCase())
    if (byName) byName.email = q.email
    else x.members.push({ id: uid(), name: label, color: MEMBER_COLORS[x.members.length % MEMBER_COLORS.length], email: q.email })
  })
  await joinApi({ fileId, done: [q.email] }).catch(() => undefined)
  dropJoin(tripId, q.email)
}
/** 주인: 참여 요청을 거절한다 */
export async function denyJoin(tripId: string, q: JoinRequest) {
  await ensureToken()
  const fileId = store().trips.find((x) => x.id === tripId)?.drive?.fileId
  if (fileId) await joinApi({ fileId, deny: [q.email] })
  dropJoin(tripId, q.email)
}
function dropJoin(tripId: string, email: string) {
  const cur = joinState[tripId]
  const rest = cur?.requests?.filter((r) => r.email !== email) ?? []
  const next = { ...joinState }
  if (rest.length) next[tripId] = { requests: rest, count: rest.length }; else delete next[tripId]
  setJoinState(next)
}

export async function removeEditor(fileId: string, permissionId: string) {
  const r = await api(`${API}/files/${fileId}/permissions/${permissionId}`, { method: 'DELETE' })
  if (!r.ok && r.status !== 404) throw new Error(tr('내보내지 못했습니다'))
}

/** 초대 링크. 받는 사람은 열기 전엔 여행을 못 읽으므로 제목을 링크에 담는다: #/join/<파일 id>?t=<제목> */
export const joinLink = (fileId: string, title?: string) => `${location.origin}${location.pathname}#/join/${fileId}${title?.trim() ? `?t=${encodeURIComponent(title.trim().slice(0, 60))}` : ''}`

/* Google Picker: drive.file 권한에서는 공유받은 파일을 사용자가 한 번 골라 줘야 앱이 열 수 있다 */
type PickerNS = {
  DocsView: new (id?: unknown) => { setFileIds: (ids: string) => unknown; setMode: (m: unknown) => unknown; setIncludeFolders: (b: boolean) => unknown }
  PickerBuilder: new () => Record<string, (...a: unknown[]) => unknown> & { build: () => { setVisible: (b: boolean) => void; dispose?: () => void } }
  ViewId: { DOCS: unknown }; DocsViewMode: { LIST: unknown }; Feature: { NAV_HIDDEN: unknown }; Action: { PICKED: string; CANCEL: string }
}
let pickerPromise: Promise<PickerNS> | null = null
function loadPicker(): Promise<PickerNS> {
  const ns = () => (window as unknown as { google?: { picker?: PickerNS } }).google?.picker
  if (ns()) return Promise.resolve(ns()!)
  pickerPromise ??= loadScript('https://apis.google.com/js/api.js').then(() => new Promise<PickerNS>((resolve, reject) => {
    (window as unknown as { gapi: { load: (n: string, o: { callback: () => void; onerror: () => void }) => void } }).gapi.load('picker', {
      callback: () => (ns() ? resolve(ns()!) : reject(new Error(tr('Google 파일 선택 화면을 열지 못했습니다')))),
      onerror: () => reject(new Error(tr('Google 파일 선택 화면을 열지 못했습니다'))),
    })
  })).catch((e) => { pickerPromise = null; throw e })
  return pickerPromise
}

async function pickSharedFile(fileId: string, account?: string): Promise<boolean> {
  const p = await loadPicker()
  return new Promise((resolve) => {
    const view = new p.DocsView(p.ViewId.DOCS)
    view.setFileIds(fileId); view.setMode(p.DocsViewMode.LIST); view.setIncludeFolders(false)
    const b = new p.PickerBuilder()
    b.addView(view); b.setOAuthToken(token!.value); b.setDeveloperKey(API_KEY); b.setAppId(APP_ID)
    b.setLocale(lang === 'en' ? 'en' : 'ko'); b.setTitle(account ? tr('{0} 계정 · 여행 파일을 고르세요 (안 보이면 닫고 다른 계정으로)', account) : tr('함께 편집할 여행 파일을 선택하세요')); b.setOrigin(location.origin); b.enableFeature(p.Feature.NAV_HIDDEN)
    b.setCallback((d: { action: string; docs?: { id: string }[] }) => {
      if (d.action === p.Action.PICKED) resolve(Boolean(d.docs?.some((x) => x.id === fileId)))
      else if (d.action === p.Action.CANCEL) resolve(false)
    })
    b.build().setVisible(true)
  })
}

/** 지금 연결된 Google 계정 이메일 */
export async function whoAmI(): Promise<string | undefined> {
  try { const r = await api(`${API}/about?fields=user(emailAddress)`); return r.ok ? (await r.json()).user?.emailAddress : undefined } catch { return undefined }
}

/** 초대 링크로 들어온 여행을 연다. 여행 id를 돌려주고, 사용자가 파일을 고르지 않았으면 null */
export async function openSharedTrip(fileId: string, switchAccount = false): Promise<string | null> {
  if (switchAccount) { setToken(null); await requestToken(true) } else if (!tokenValid()) await requestToken()
  setMeta({ connected: true })
  let meta = await remoteMeta(fileId)
  if (!meta && sharingConfigured) {
    // 고르는 화면 제목에 지금 계정을 보여 준다: '문서가 없습니다'면 초대받지 않은 계정이라는 걸 바로 알게
    if (!(await pickSharedFile(fileId, await whoAmI()))) return null
    meta = await remoteMeta(fileId)
  }
  if (!meta) throw new Error(tr('이 여행을 열 권한이 없습니다. 초대받은 Google 계정으로 로그인했는지 확인하세요'))
  const remote = await download(fileId)
  const local = store().trips.find((x) => x.id === remote.id)
  const mine = local?.drive?.role === 'owner'
  // 예전 초대 링크: 이 기기가 이미 같은 여행의 다른(지금 쓰는) 파일에 이어져 있고 그 파일이 열리면, 연결은 그대로 두고 내용만 합친다
  const current = local?.drive?.fileId
  if (current && current !== fileId) {
    const cm = await remoteMeta(current).catch(() => null)
    if (cm && !cm.trashed) {
      mergeIntoLocal(remote, { error: undefined, noAccess: undefined, joinedFrom: fileId })
      setStatus({ kind: 'idle', lastSync: getMeta().lastSync })
      await syncNow({ pull: true }).catch(() => undefined)
      return remote.id
    }
  }
  const { merged } = mergeIntoLocal(remote, {
    fileId, version: meta.version, role: mine ? 'owner' : 'editor', error: undefined, noAccess: undefined,
    modifiedBy: meta.lastModifyingUser?.me ? undefined : meta.lastModifyingUser?.displayName, modifiedAt: meta.modifiedTime,
  })
  setStatus({ kind: 'idle', lastSync: getMeta().lastSync })
  scheduleSync(1000)
  return merged.id
}

/* ── 사진 백업 ── */
/** 여행의 모든 사진 키 (기록 사진 + 지출 영수증) */
export const tripPhotoKeys = (t: Trip) => [...Object.values(t.journal).flatMap((j) => j.photos), ...t.expenses.flatMap((e) => e.receipts ?? [])]
/** 아직 Drive에 올리지 않은 사진 수 (모든 여행) */
export function localPhotoCount(trips: Trip[] = store().trips) {
  return trips.reduce((n, t) => n + tripPhotoKeys(t).filter((k) => k.startsWith('photo-')).length, 0)
}

async function ensurePhotoFolder(): Promise<string> {
  const meta = getMeta()
  if (meta.photoFolderId) {
    const r = await api(`${API}/files/${meta.photoFolderId}?fields=id,trashed`)
    if (r.ok && !(await r.json()).trashed) return meta.photoFolderId
  }
  const parent = await ensureFolder()
  const q = encodeURIComponent(`name='photos' and mimeType='${FOLDER_MIME}' and '${parent}' in parents and trashed=false`)
  const found = await api(`${API}/files?q=${q}&fields=files(id)`)
  let id = found.ok ? ((await found.json()).files as { id: string }[])[0]?.id : undefined
  if (!id) {
    const r = await api(`${API}/files?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'photos', mimeType: FOLDER_MIME, parents: [parent] }) })
    if (!r.ok) throw new Error(tr('Drive에 사진 폴더를 만들지 못했습니다'))
    id = (await r.json()).id as string
  }
  setMeta({ photoFolderId: id })
  return id
}

/** 함께 편집하는 동행도 볼 수 있게, 링크가 있는 사람은 볼 수 있는 사진으로 바꾼다 (파일 id는 여행 참여자만 안다) */
async function openToCompanions(fileId: string) {
  await api(`${API}/files/${fileId}/permissions?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'anyone', role: 'reader' }) }).catch(() => undefined)
}

async function uploadPhoto(blob: Blob, name: string): Promise<string> {
  const boundary = `trj${Math.random().toString(36).slice(2)}`
  const metadata = JSON.stringify({ name, parents: [await ensurePhotoFolder()], mimeType: 'image/jpeg' })
  const body = new Blob([`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: image/jpeg\r\n\r\n`, blob, `\r\n--${boundary}--`])
  const r = await api(`${UPLOAD}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body })
  if (!r.ok) throw new Error(tr('사진을 Drive에 올리지 못했습니다'))
  return (await r.json()).id as string
}

/** 이 기기에만 있는 사진을 Drive에 올리고, 여행의 사진 키를 Drive 것으로 바꾼다. 한 번에 12장씩 */
async function backupPhotos() {
  let done = 0
  for (const t of store().trips) {
    for (const [date, j] of Object.entries(t.journal)) {
      for (const key of j.photos.filter((k) => k.startsWith('photo-'))) {
        if (done >= 12) { scheduleSync(2000); return }
        const blob = await getPhoto(key)
        if (!blob) { store().mutate(t.id, (x) => { x.journal[date].photos = x.journal[date].photos.filter((k) => k !== key) }); continue }
        const id = await uploadPhoto(blob, `${t.title} ${date}.jpg`)
        if (t.drive?.role) await openToCompanions(id)
        const remote = `drive:${id}`
        await putPhoto(remote, blob)
        store().mutate(t.id, (x) => { const e = x.journal[date]; if (e) e.photos = e.photos.map((k) => (k === key ? remote : k)) })
        await removePhoto(key)
        done++
      }
    }
    // 지출 영수증 사진
    for (const e of t.expenses) {
      for (const key of (e.receipts ?? []).filter((k) => k.startsWith('photo-'))) {
        if (done >= 12) { scheduleSync(2000); return }
        const drop = (x: Trip) => { const ex = x.expenses.find((y) => y.id === e.id); if (ex) ex.receipts = (ex.receipts ?? []).filter((k) => k !== key) }
        const blob = await getPhoto(key)
        if (!blob) { store().mutate(t.id, drop); continue }
        const id = await uploadPhoto(blob, `${t.title} ${tr('영수증')} ${e.date} ${e.title}.jpg`.replace(/[\\/:*?"<>|]/g, ' '))
        if (t.drive?.role) await openToCompanions(id)
        const remote = `drive:${id}`
        await putPhoto(remote, blob)
        store().mutate(t.id, (x) => { const ex = x.expenses.find((y) => y.id === e.id); if (ex) ex.receipts = (ex.receipts ?? []).map((k) => (k === key ? remote : k)) })
        await removePhoto(key)
        done++
      }
    }
  }
}

/** Drive에 백업된 사진 받기: 내 사진은 로그인으로, 동행의 사진은 링크 공개 파일이라 API 키로 받는다 */
setRemotePhotoFetcher(async (fileId) => {
  if (tokenValid()) {
    try { const r = await api(`${API}/files/${fileId}?alt=media`); if (r.ok) return await r.blob() } catch { /* 아래 방법으로 */ }
  }
  if (API_KEY) {
    const r = await fetch(`${API}/files/${fileId}?alt=media&key=${API_KEY}`)
    if (r.ok) return await r.blob()
  }
  return null
})

/* ── 시작 ── */
if (typeof window !== 'undefined') {
  // 여행이 바뀔 때마다 올릴 준비를 한다
  useStore.subscribe((s, prev) => { if (s.trips !== prev.trips && s.trips.some(isPending)) scheduleSync() })
  addEventListener('online', () => scheduleSync(1000))
  // 화면을 보고 있는 동안 30초마다, 그리고 앱으로 돌아올 때마다 다른 사람의 변경을 가져온다
  const pull = () => { if (document.visibilityState === 'visible' && tokenValid()) void syncNow({ pull: true }) }
  setInterval(pull, 30_000)
  document.addEventListener('visibilitychange', pull)
  // 브라우저가 저장 공간을 임의로 비우지 않도록 요청한다
  void navigator.storage?.persist?.()
}
