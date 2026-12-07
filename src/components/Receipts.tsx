import { tr } from '../i18n'
import { Cloud, ImageOff, Plus, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { isBackedUp, usePhoto } from '../lib/photos'

/**
 * 지출의 영수증 사진: 작은 사진 칸 + 누르면 크게 보기.
 * 사진은 기록 탭 사진과 같은 곳(이 기기 → Drive 백업)에 둔다.
 */
function Thumb({ k, onOpen, onRemove }: { k: string; onOpen: () => void; onRemove?: () => void }) {
  const url = usePhoto(k)
  return (
    <div className="photo receipt-thumb">
      <button className="receipt-open" onClick={onOpen} aria-label={tr('영수증 크게 보기')}>
        {url && url !== 'missing' && <img src={url} alt="" loading="lazy" />}
        {url === 'missing' && <span className="photo-missing" title={tr('이 사진을 불러오지 못했습니다')}><ImageOff size={20} /></span>}
      </button>
      {isBackedUp(k) && url !== 'missing' && <span className="photo-cloud" aria-label={tr('Drive에 백업됨')}><Cloud size={12} /></span>}
      {onRemove && <button className="photo-x" onClick={onRemove} aria-label={tr('영수증 사진 빼기')}><X size={14} /></button>}
    </div>
  )
}

function Viewer({ k, onClose }: { k: string; onClose: () => void }) {
  const url = usePhoto(k)
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])
  return (
    <div className="receipt-viewer" role="dialog" aria-label={tr('영수증')} onClick={onClose}>
      {url && url !== 'missing' ? <img src={url} alt={tr('영수증')} onClick={(e) => e.stopPropagation()} /> : <p>{url === 'missing' ? tr('이 사진을 불러오지 못했습니다') : tr('불러오는 중…')}</p>}
      <button className="receipt-close" onClick={onClose} aria-label={tr('닫기')}><X size={22} /></button>
    </div>
  )
}

export default function Receipts({ keys, onAdd, onRemove, busy }: { keys: string[]; onAdd?: (files: File[]) => void; onRemove?: (k: string) => void; busy?: boolean }) {
  const [open, setOpen] = useState<string>()
  return (
    <>
      <div className="photos receipts">
        {keys.map((k) => <Thumb key={k} k={k} onOpen={() => setOpen(k)} onRemove={onRemove && (() => onRemove(k))} />)}
        {onAdd && (
          <label className="photo receipt-add" aria-busy={busy}>
            <Plus size={20} />
            <span>{busy ? tr('저장 중…') : tr('영수증 추가')}</span>
            <input type="file" accept="image/*" multiple hidden disabled={busy} onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) onAdd(f) }} />
          </label>
        )}
      </div>
      {open && <Viewer k={open} onClose={() => setOpen(undefined)} />}
    </>
  )
}
