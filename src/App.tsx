import { tr } from './i18n'
import { today } from './lib/util'
import ViewPage from './components/ViewPage'
import { initViewSync } from './lib/viewLink'
import { initTripTranslations } from './lib/translate'
import { useEffect } from 'react'
import { JoinPage } from './components/DriveUI'
import Home from './components/Home'
import NewTrip from './components/NewTrip'
import TripPage from './components/TripPage'
import { Toast, UpdateBar, go, toast, useRoute } from './components/ui'
import { initDrive, setJoinNotifier } from './lib/drive'
import { decodeTrip } from './lib/share'
import { externalUrl, inAppName, openOutsideLabel } from './lib/inApp'
import { useStore } from './store'

export default function App() {
  const route = useRoute()
  const add = useStore((s) => s.add)

  useEffect(() => {
    // 링크로 초대한 동행이 들어오면 알린다
    setJoinNotifier((names, title) => toast(tr('{0} 님이 「{1}」 참여를 요청했어요. 여행 화면에서 허용하세요', names.join(', '), title)))
    initDrive(); initViewSync(); initTripTranslations()
  }, [])

  // 앱을 열면 여행 중인 여행의 오늘 일정으로 바로 들어간다 (홈 화면으로 열었을 때, 이번 실행에서 한 번만).
  // 여행 중인 여행이 여럿이면 가장 최근에 고친 것. 여행 중이 아니면 내 여행 목록 그대로
  useEffect(() => {
    try { if (sessionStorage.getItem('trj-launched')) return; sessionStorage.setItem('trj-launched', '1') } catch { /* 저장 공간 없음 */ }
    if (route !== '/') return
    const now = today()
    const on = useStore.getState().trips.filter((t) => t.start <= now && now <= t.end).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]
    if (on) go(`/trip/${on.id}`, true)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // 복사본 링크(#/import/…)로 들어오면 여행을 이 기기에 담고 바로 연다
  useEffect(() => {
    if (!route.startsWith('/import/')) return
    const trip = decodeTrip(route.slice('/import/'.length))
    if (trip) { add(trip); toast(tr('공유받은 여행을 담았습니다')); go(`/trip/${trip.id}`, true) }
    else { toast(tr('링크가 잘렸거나 손상되었습니다. 보낸 사람에게 다시 받아 주세요')); go('/', true) }
  }, [route, add])

  let page = <Home />
  if (route === '/new') page = <NewTrip />
  else if (route.startsWith('/trip/')) page = <TripPage key={route} id={route.slice('/trip/'.length)} />
  else if (route.startsWith('/join/')) {
    // #/join/<파일 id>?t=<여행 제목>
    const [id, q] = route.slice('/join/'.length).split('?')
    const title = new URLSearchParams(q ?? '').get('t')?.trim().slice(0, 60) || undefined
    page = <JoinPage fileId={id} title={title} />
  }
  else if (route.startsWith('/import/')) page = <div className="shell" />
  else if (route.startsWith('/v/')) page = <ViewPage key={route} source={`k/${route.slice('/v/'.length)}`} />
  else if (route.startsWith('/view/')) page = <ViewPage key={route} source={route.slice('/view/'.length)} />

  // 카카오톡 등 앱 안 브라우저에서 열렸는데 밖으로 넘어가지 않았으면 (초대 화면은 자체 안내가 있다)
  const app = inAppName(), ext = app && !route.startsWith('/join/') ? externalUrl(location.href) : undefined
  return <>
    {ext && (
      <div className="access-bar" role="status" style={{ position: 'sticky', top: 0, zIndex: 50 }}>
        <p>{tr('{0} 안에서는 Google 로그인과 사진 저장이 막힐 수 있습니다.', app!)}</p>
        <a className="btn btn-primary" href={ext}>{tr(openOutsideLabel())}</a>
      </div>
    )}
    {page}<Toast /><UpdateBar />
  </>
}
