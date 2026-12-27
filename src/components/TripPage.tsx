import { tr } from '../i18n'
import { prefetchTrip, translating, tx, useTranslations } from '../lib/translate'
import { motion } from 'framer-motion'
import { ArrowLeft, BookOpen, Copy, Download, Eye, Link2, ListChecks, MoreHorizontal, Route, Send, Share2, Smartphone, UserPlus, Wallet } from 'lucide-react'
import { useEffect, useState } from 'react'
import { onAnnounced, takeAnnounced, type Invitee } from '../lib/invite'
import { shareLink } from '../lib/share'
import WidgetSheet from './WidgetSheet'
import { NoViewServer, createViewLink, onViewLinks, removeViewLink, savedViewLink, shortViewLink } from '../lib/viewLink'
import { approveJoin, denyJoin, driveConfigured, processJoins, reconnectDrive, reopenWithAccount, startViewLink, stopViewLink, useDriveStatus, useJoinRequests, viewLink, type JoinRequest } from '../lib/drive'
import { diffDays, download, fmtRange, haptic, today } from '../lib/util'
import { useStore } from '../store'
import type { Trip } from '../types'
import BudgetTab from './BudgetTab'
import { CoEdit, DriveChip } from './DriveUI'
import JournalTab from './JournalTab'
import PlanTab from './PlanTab'
import PrepTab from './PrepTab'
import TripSettings from './TripSettings'
import Companions from './Companions'
import { Avatars, RouteArt, Sheet, copy, go, toast } from './ui'

const TABS = [
  { id: 'plan', label: tr('일정'), Icon: Route },
  { id: 'budget', label: tr('예산'), Icon: Wallet },
  { id: 'prep', label: tr('준비'), Icon: ListChecks },
  { id: 'journal', label: tr('기록'), Icon: BookOpen },
] as const
type TabId = (typeof TABS)[number]['id']

export default function TripPage({ id }: { id: string }) {
  const trip = useStore((s) => s.trips.find((t) => t.id === id))
  const mutate = useStore((s) => s.mutate)
  const [tab, setTab] = useState<TabId>('plan')
  const [sharing, setSharing] = useState(false)
  const [managing, setManaging] = useState(false)
  const [people, setPeople] = useState(false)
  const [titleFocus, setTitleFocus] = useState(false)
  useTranslations()
  // 여행을 열면 그 여행의 글을 한꺼번에 옮겨 둔다
  useEffect(() => { prefetchTrip(useStore.getState().trips.find((t) => t.id === id)) }, [id])
  const [invites, setInvites] = useState<Invitee[]>()
  const [reopening, setReopening] = useState(false)
  const drive = useDriveStatus()
  // 새 여행을 만들며 편집 권한을 준 동행이 있으면, 동행 관리를 열어 초대장을 보내게 한다
  useEffect(() => {
    const show = (p: Invitee[]) => { setInvites(p); setPeople(true) }
    const waiting = takeAnnounced(id)
    if (waiting) show(waiting)
    return onAnnounced(id, show)
  }, [id])

  if (!trip) {
    return (
      <div className="shell"><div className="empty" style={{ paddingTop: 120 }}>
        <strong>{tr('여행을 찾을 수 없습니다')}</strong>{tr('이 기기에 저장되지 않았거나 삭제된 여행입니다.')}
        <div style={{ marginTop: 16 }}><button className="btn btn-primary" onClick={() => go('/', true)}>{tr('내 여행 보기')}</button></div>
      </div></div>
    )
  }

  const now = today()
  const badge = now > trip.end ? tr('다녀옴') : now >= trip.start ? `DAY ${diffDays(trip.start, now) + 1}` : `D-${diffDays(now, trip.start)}`

  return (
    <div className="shell wide">
      <header className="trip-head">
        <div className="topbar">
          <button className="icon-btn" aria-label={tr('내 여행으로')} onClick={() => go('/')}><ArrowLeft size={22} /></button>
          {/* 고치는 동안에는 원래 이름, 아닐 때는 화면 언어로 옮긴 이름 */}
          <input className="title-input" aria-label={tr('여행 이름')} value={titleFocus ? trip.title : tx(trip.title)} onFocus={() => setTitleFocus(true)} onBlur={() => setTitleFocus(false)} onChange={(e) => mutate(trip.id, (t) => { t.title = e.target.value })} />
          <button className="icon-btn" aria-label={tr('공유와 내보내기')} onClick={() => setSharing(true)}><Share2 size={20} /></button>
          <button className="icon-btn" aria-label={tr('여행 관리')} onClick={() => setManaging(true)}><MoreHorizontal size={22} /></button>
        </div>
        <div className="meta">
          <p><span className="num">{badge}</span>{fmtRange(trip.start, trip.end)}{translating() && <span className="tx-busy">{tr('번역 중')}</span>}</p>
          <span className="head-actions"><DriveChip compact /><button className="avatars-btn" onClick={() => setPeople(true)} aria-label={tr('동행 관리')}><Avatars members={trip.members} /><UserPlus size={15} /></button></span>
        </div>
      </header>

      {/* 초대받은 여행인데 지금 계정으로 열 수 없다 (동행 이메일이 바뀐 경우 등): 초대받은 계정으로 다시 열기 */}
      {trip.drive?.role === 'editor' && trip.drive.noAccess && (
        <div className="access-bar" role="alert">
          <p>{tr('지금 Google 계정으로는 이 여행의 최신 내용을 받을 수 없습니다. 초대받은 이메일 계정으로 다시 여세요.')}</p>
          <button className="btn btn-primary" disabled={reopening} onClick={async () => {
            setReopening(true)
            try { if (await reopenWithAccount(trip.id)) toast(tr('초대받은 계정으로 다시 열고 최신 내용을 받았습니다')); else toast(tr('여행 파일을 고르지 않았습니다. 초대받은 계정인지 확인하세요')) }
            catch (e) { toast((e as Error).message) } finally { setReopening(false) }
          }}>{reopening ? tr('여는 중') : tr('초대받은 계정으로 다시 열기')}</button>
        </div>
      )}

      {/* 함께 쓰는 여행인데 Google 연결이 끊겼다 (토큰은 한 시간짜리): 동행의 변경을 아직 못 받았다는 걸 크게 알린다 */}
      {trip.drive?.role && !trip.drive.noAccess && drive.kind === 'reconnect' && (
        <div className="access-bar" role="status">
          <p>{tr('Google 연결이 끊겨 동행이 고친 최신 내용을 아직 받지 못했습니다.')}</p>
          <button className="btn btn-primary" disabled={reopening} onClick={async () => {
            setReopening(true)
            try { await reconnectDrive(); toast(tr('최신 내용을 받았습니다')) }
            catch (e) { toast((e as Error).message) } finally { setReopening(false) }
          }}>{reopening ? tr('받는 중') : tr('최신 내용 받기')}</button>
        </div>
      )}

      {trip.drive?.role === 'owner' && <JoinRequests tripId={trip.id} />}

      <main className="trip-main">
        {tab === 'plan' && <PlanTab trip={trip} />}
        {tab === 'budget' && <BudgetTab trip={trip} />}
        {tab === 'prep' && <PrepTab trip={trip} />}
        {tab === 'journal' && <JournalTab trip={trip} />}
        {tab !== 'plan' && <div className="side-art"><RouteArt trip={trip} animate /></div>}
      </main>

      <nav className="tabbar" role="tablist" aria-label={tr('여행 메뉴')}>
        {TABS.map(({ id: t, label, Icon }) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => { setTab(t); haptic(); scrollTo(0, 0) }}>
            {tab === t && <motion.i layoutId="tab-pill" className="pill" transition={{ type: 'spring', damping: 30, stiffness: 400 }} />}
            <Icon size={22} strokeWidth={tab === t ? 2.4 : 1.9} />
            {label}
          </button>
        ))}
      </nav>

      <TripSettings trip={trip} open={managing} onClose={() => setManaging(false)} />
      <Companions trip={trip} open={people} invites={invites} onClose={() => { setPeople(false); setInvites(undefined) }} />
      <ShareSheet trip={trip} open={sharing} onClose={() => setSharing(false)} onJournal={() => { setTab('journal'); scrollTo(0, 0) }} onManage={() => setManaging(true)} />
    </div>
  )
}

function ShareSheet({ trip, open, onClose, onJournal, onManage }: { trip: Trip; open: boolean; onClose: () => void; onJournal: () => void; onManage: () => void }) {

  const send = async () => {
    const url = shareLink(trip)
    if (navigator.share) {
      try { await navigator.share({ title: trip.title, text: tr('{0} 일정을 함께 봐요', trip.title), url }); return } catch { /* 공유 창을 닫은 경우 링크 복사로 넘어간다 */ }
    }
    copy(url, tr('링크를 복사했습니다. 받은 사람이 열면 여행이 그대로 담깁니다'))
  }
  return (
    <Sheet open={open} onClose={onClose} title={tr('공유와 내보내기')}>
      <div className="stack">
        <ViewLink trip={trip} />
        <CoEdit trip={trip} />
        <WidgetRow trip={trip} />
        <div className="list">
          <button onClick={send}><Link2 size={20} /><span className="grow"><b>{tr('고칠 수 있는 사본 보내기')}</b><small>{tr('받은 사람은 따로 고치는 사본을 갖습니다 (로그인 없음)')}</small></span></button>
          <button onClick={() => { onClose(); onJournal() }}><BookOpen size={20} /><span className="grow"><b>{tr('이미지·블로그·유튜브용 내보내기')}</b><small>{tr('기록 탭에서 할 수 있습니다')}</small></span></button>
          <button onClick={() => { download(`${trip.title}.trj.json`, JSON.stringify(trip, null, 2), 'application/json'); toast(tr('파일로 저장했습니다')) }}><Download size={20} /><span className="grow"><b>{tr('파일로 저장')}</b><small>{tr('내 드라이브에 보관하고, 홈에서 다시 불러올 수 있습니다')}</small></span></button>
        </div>
        <button className="btn btn-quiet" onClick={() => { onClose(); onManage() }}><MoreHorizontal size={16} />{tr('기간 바꾸기·여행 삭제는 여행 관리에서')}</button>
      </div>
    </Sheet>
  )
}

/**
 * 로그인 없이 보는 링크. 짧은 주소(#/v/…)로 일정·예산·준비물을 보여 주고, 고치면 1분 안팎으로 반영된다.
 * 앱 서버에 보기 저장소가 없는 배포에서는 Google Drive 보기 파일로 대신 만든다.
 */
function ViewLink({ trip }: { trip: Trip }) {
  const [busy, setBusy] = useState(false)
  const [, rerender] = useState(0)
  useEffect(() => onViewLinks(() => rerender((n) => n + 1)), [])
  const saved = savedViewLink(trip.id)
  const drive = trip.drive?.view
  const owner = trip.drive?.role !== 'editor'
  const url = saved ? shortViewLink(saved.id) : drive ? viewLink(drive.fileId) : ''
  const send = async (link: string) => {
    const text = tr('{0} 일정이에요. 로그인 없이 볼 수 있어요', trip.title)
    if (navigator.share) { try { await navigator.share({ title: trip.title, text, url: link }); return } catch { /* 닫으면 복사로 */ } }
    copy(link, tr('보기 링크를 복사했습니다'))
  }
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn() } catch (e) { toast((e as Error).message) } finally { setBusy(false) } }
  const make = () => run(async () => {
    let link: string
    try { link = shortViewLink(await createViewLink(trip)) } catch (e) {
      if (!(e instanceof NoViewServer) || !driveConfigured || !owner) throw e
      link = viewLink(await startViewLink(trip.id))
    }
    toast(tr('보기 링크를 만들었습니다'))
    await send(link)
  })
  const stop = () => run(async () => {
    if (saved) await removeViewLink(trip.id)
    if (drive && owner) await stopViewLink(trip.id)
    toast(tr('보기 링크를 껐습니다. 전에 보낸 링크는 더 열리지 않습니다'))
  })
  return (
    <section className="coedit">
      <h3><Eye size={18} />{tr('로그인 없이 보여 주기')}</h3>
      <p className="hint" style={{ marginTop: 0 }}>{url
        ? tr('보기 링크가 켜져 있습니다. 링크가 있는 사람은 로그인 없이 일정·예산·준비물을 보고, 고친 내용은 1분 안팎으로 반영됩니다.')
        : tr('짧은 링크 하나로 일정·예산·준비물을 보여 줍니다. 받는 사람은 앱 설치나 로그인 없이 보고, 고친 내용은 1분 안팎으로 반영됩니다.')}
        {' '}{tr('동행 이메일·예약번호·기록은 보이지 않습니다.')}</p>
      {url ? (
        <div className="view-actions">
          <button className="btn btn-primary" disabled={busy} onClick={() => send(url)}><Send size={16} />{tr('보기 링크 보내기')}</button>
          <button className="btn btn-ghost" disabled={busy} onClick={() => copy(url, tr('보기 링크를 복사했습니다'))} aria-label={tr('보기 링크 복사')}><Copy size={16} /></button>
          {(saved || owner) && <button className="btn btn-quiet" disabled={busy} onClick={stop}>{tr('끄기')}</button>}
        </div>
      ) : <button className="btn btn-primary btn-block" disabled={busy} onClick={make}><Eye size={18} />{tr('보기 링크 만들기')}</button>}
    </section>
  )
}

/**
 * 홈 화면 위젯 만들기. 보기 링크가 없어도 항상 보인다.
 * 위젯은 짧은 보기 링크(앱 서버)로만 동작하므로, 없으면 누를 때 만든다 (Drive 보기 링크만 있을 때도)
 */
function WidgetRow({ trip }: { trip: Trip }) {
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [, rerender] = useState(0)
  useEffect(() => onViewLinks(() => rerender((n) => n + 1)), [])
  const saved = savedViewLink(trip.id)
  const start = async () => {
    setBusy(true)
    try {
      if (!saved) await createViewLink(trip)
      setOpen(true)
    } catch (e) {
      toast(e instanceof NoViewServer ? tr('홈 화면 위젯을 쓰려면 앱 서버에 보기 저장소(Cloudflare KV, TRJ_VIEWS)를 연결해야 합니다') : (e as Error).message)
    } finally { setBusy(false) }
  }
  return (
    <>
      <div className="list"><button className="wrap" disabled={busy} onClick={start}><Smartphone size={20} /><span className="grow"><b>{tr('홈 화면 위젯 만들기')}</b><small>{saved
        ? tr('오늘 일정과 D-day를 휴대폰 홈 화면에서 봅니다')
        : tr('오늘 일정과 D-day를 휴대폰 홈 화면에서 봅니다. 누르면 보기 링크도 함께 켜집니다')}</small></span></button></div>
      {saved && <WidgetSheet open={open} onClose={() => setOpen(false)} viewId={saved.id} />}
    </>
  )
}

/**
 * 링크로 받은 초대의 참여 요청: 주인이 허용하면 그 이메일로 편집 권한을 주고 동행에 넣는다.
 * Google 연결이 끊겼으면 누가 요청했는지는 모르고 개수만 안다 → 연결하면 보인다
 */
function JoinRequests({ tripId }: { tripId: string }) {
  const join = useJoinRequests(tripId)
  const [busy, setBusy] = useState<string>()
  if (!join?.count) return null
  const act = (q: JoinRequest, ok: boolean) => async () => {
    setBusy(q.email)
    try {
      if (ok) { await approveJoin(tripId, q); toast(tr('{0} 님을 동행으로 넣고 편집 권한을 줬습니다', q.name || q.email)) }
      else { await denyJoin(tripId, q); toast(tr('참여 요청을 거절했습니다')) }
    } catch (e) { toast((e as Error).message) } finally { setBusy(undefined) }
  }
  if (!join.requests) {
    return (
      <div className="access-bar" role="status">
        <p>{tr('링크로 참여 요청이 {0}건 왔습니다. Google에 연결하면 누가 요청했는지 보고 허용할 수 있습니다.', join.count)}</p>
        <button className="btn btn-primary" disabled={Boolean(busy)} onClick={async () => {
          setBusy('*'); try { await reconnectDrive(); await processJoins() } catch (e) { toast((e as Error).message) } finally { setBusy(undefined) }
        }}>{busy ? tr('여는 중') : tr('요청 확인하기')}</button>
      </div>
    )
  }
  return (
    <>
      {join.requests.map((q) => (
        <div key={q.email} className="access-bar" role="status">
          <p>{tr('{0} 님이 참여를 요청했습니다', q.name || q.email.split('@')[0])}<br /><small>{q.email}</small></p>
          <span style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-ghost" disabled={busy === q.email} onClick={act(q, false)}>{tr('거절')}</button>
            <button className="btn btn-primary" disabled={busy === q.email} onClick={act(q, true)}>{busy === q.email ? tr('처리 중') : tr('허용')}</button>
          </span>
        </div>
      ))}
    </>
  )
}
