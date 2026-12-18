import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { loadWorldAirports } from './data/airports'
import { lang } from './i18n'
import { startUpdates } from './lib/appUpdate'
import { leaveInApp, restoreRoute } from './lib/inApp'
import './styles.css'

document.documentElement.lang = lang
// 크롬으로 넘어오며 ?r= 로 옮긴 화면 경로를 되돌리고, 카카오톡 등 앱 안 브라우저면 밖의 브라우저(안드로이드는 크롬)로 넘긴다
restoreRoute()
leaveInApp()
// 홈 화면 앱도 새 배포를 받게 (새 버전 확인·적용)
startUpdates()
// '앱 새로 받기'가 붙인 ?v= 꼬리는 주소에서 지운다
if (/[?&]v=\d+/.test(location.search)) history.replaceState(null, '', location.pathname + location.hash)
// 예전 화면이 지워진 지난 버전 파일을 부르다 실패하면 새 버전으로 다시 연다
window.addEventListener('vite:preloadError', () => location.reload())

// 세계 공항 목록을 먼저 불러온다 (항공편 화면에 공항 이름이 바로 보이게). 늦어지면 기다리지 않고 그린다
const render = () => createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
Promise.race([loadWorldAirports(), new Promise((r) => setTimeout(r, 800))]).finally(render)
