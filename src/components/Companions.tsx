import { tr } from '../i18n'
import { Check, Link2, Mail, Pencil, Plus, UserPlus, Users, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { driveConfigured, ensureToken, inviteByEmail, joinLink, listEditors, removeEditor, startSharing, tokenValid, useDriveStatus, type Editor } from '../lib/drive'
import { mergePeople, type Person as PersonOf } from '../lib/people'
import { uid } from '../lib/util'
import { MEMBER_COLORS, useStore } from '../store'
import type { Group, Trip } from '../types'
import { dropMemberFromGroups, newGroup, removeGroup } from '../lib/groups'
import { Avatar, Sheet, copy, toast } from './ui'
import InviteSend from './InviteSend'
import type { Invitee } from '../lib/invite'

const same = (a?: string, b?: string) => Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase())
const fail = (e: unknown) => toast((e as Error).message || tr('문제가 생겼습니다. 다시 시도하세요'))

type Person = PersonOf<Editor>

/**
 * 동행 관리: 이름 추가·빼기, 이메일 초대, 편집 권한 확인·내보내기를 한 곳에서.
 * - 이름만 있는 동행은 예산 나누기·준비물 담당에만 쓰인다 (앱에서 여행을 보지는 못한다)
 * - 이메일을 넣으면 함께 편집 초대가 가고, 그 사람도 같은 여행을 고칠 수 있다
 * - 동행의 이메일과 Drive 편집자의 이메일이 같으면 한 사람으로 보여 준다
 */
export default function Companions({ trip, open, onClose, invites }: { trip: Trip; open: boolean; onClose: () => void; invites?: Invitee[] }) {
  const mutate = useStore((s) => s.mutate)
  const status = useDriveStatus()
  const [editors, setEditors] = useState<Editor[]>()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  /** 고치는 중인 동행: 이름과 이메일 */
  const [renaming, setRenaming] = useState<{ id: string; name: string; email: string }>()
  const [inviting, setInviting] = useState<{ id: string; email: string }>()
  /** 편집 권한을 줬고, 아직 초대장을 보내야 하는 사람들 */
  const [sent, setSent] = useState<Invitee[]>([])
  const fileId = trip.drive?.fileId
  const role = trip.drive?.role
  const owner = !role || role === 'owner'
  const live = status.kind === 'idle' || status.kind === 'syncing'

  const refresh = async (id = fileId) => { if (id && tokenValid() && (role === 'owner' || !role)) setEditors(await listEditors(id).catch(() => undefined)) }
  useEffect(() => { if (open) { setName(''); setEmail(''); setRenaming(undefined); setInviting(undefined); setSent(invites ?? []) } }, [open, invites])
  useEffect(() => { if (open) void refresh() }, [open, fileId, live]) // eslint-disable-line react-hooks/exhaustive-deps

  // 동행과 편집자를 이메일로 묶는다. 여행 주인(Drive owner)은 첫 동행 '나'로 본다
  const people = useMemo(() => mergePeople(trip.members, editors ?? []), [trip.members, editors])

  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn() } catch (e) { fail(e) } finally { setBusy(false) } }

  /** 함께 편집이 안 켜져 있으면 켜고 편집 권한을 준 뒤, 초대장 보내기 칸에 올린다 */
  const sendInvite = async (to: string, who: string) => {
    if (!driveConfigured) throw new Error(tr('이 앱에는 Google Drive 연결이 설정되어 있지 않습니다'))
    if (!owner) throw new Error(tr('초대받아 함께 고치는 여행입니다. 다른 사람 초대는 여행 주인이 할 수 있습니다.'))
    await ensureToken()
    const id = fileId && role ? fileId : await startSharing(trip.id)
    const { notified } = await inviteByEmail(id, to, tr('{0} 일정을 trj에서 함께해요! 아래 링크를 열고 이 메일을 받은 Google 계정으로 로그인하세요.\n{1}', trip.title, joinLink(id, trip.title)))
    setSent((s) => [...s.filter((x) => !same(x.email, to)), { name: who, email: to, notified }])
    await refresh(id)
  }

  const add = () => run(async () => {
    const n = name.trim() || email.trim().split('@')[0]
    const e = email.trim()
    if (!n) return
    if (e && !/^\S+@\S+\.\S+$/.test(e)) { toast(tr('이메일 주소를 확인하세요')); return }
    if (trip.members.some((m) => m.name === n)) { toast(tr('같은 이름이 이미 있습니다')); return }
    if (e && trip.members.some((m) => same(m.email, e))) { toast(tr('이미 들어 있는 이메일입니다')); return }
    mutate(trip.id, (t) => { t.members.push({ id: uid(), name: n, color: MEMBER_COLORS[t.members.length % MEMBER_COLORS.length], email: e || undefined }) })
    setName(''); setEmail('')
    if (e) { await sendInvite(e, n); toast(tr('{0} 님을 넣고 편집 권한을 줬습니다. 초대장을 보내세요', n)) } else toast(tr('{0} 님을 넣었습니다', n))
  })

  const remove = (p: Person) => run(async () => {
    const m = p.member
    if (m) {
      if (p.me) { toast(tr('나는 뺄 수 없습니다')); return }
      if (trip.expenses.some((x) => x.payer === m.id)) { toast(tr('{0} 님이 낸 지출이 있어 뺄 수 없습니다. 예산 탭에서 낸 사람을 먼저 바꾸세요', m.name)); return }
    }
    // 편집 권한도 있으면 함께 거둔다
    if (p.editor && p.editor.role !== 'owner' && fileId && owner) { await ensureToken(); await removeEditor(fileId, p.editor.id) }
    if (m) mutate(trip.id, (t) => {
      t.members = t.members.filter((x) => x.id !== m.id)
      t.expenses.forEach((x) => { x.split = x.split.filter((id) => id !== m.id); if (!x.split.length) x.split = [t.members[0].id] })
      t.checklist.forEach((c) => { if (c.assignee === m.id) c.assignee = undefined })
      dropMemberFromGroups(t, m.id)
    })
    await refresh()
    toast(p.editor && p.editor.role !== 'owner' ? tr('{0} 님을 빼고 편집 권한도 거뒀습니다', m?.name ?? p.editor.name ?? p.editor.email ?? '') : tr('{0} 님을 뺐습니다', m?.name ?? ''))
  })

  const adopt = (e: Editor) => mutate(trip.id, (t) => {
    t.members.push({ id: uid(), name: e.name ?? e.email?.split('@')[0] ?? tr('동행'), color: MEMBER_COLORS[t.members.length % MEMBER_COLORS.length], email: e.email })
  })

  /**
   * 이름·이메일 고치기. 함께 편집 중인 여행에서 주인이 이메일을 바꾸면
   * 예전 이메일의 편집 권한은 거두고 새 이메일로 초대한다 (잘못 적은 이메일을 바로잡을 때)
   */
  const saveEdit = (p: Person) => run(async () => {
    if (!renaming) return
    const m = trip.members.find((x) => x.id === renaming.id)
    if (!m) { setRenaming(undefined); return }
    const n = renaming.name.trim() || m.name
    const e = renaming.email.trim()
    if (e && !/^\S+@\S+\.\S+$/.test(e)) { toast(tr('이메일 주소를 확인하세요')); return }
    if (trip.members.some((x) => x.id !== m.id && x.name === n)) { toast(tr('같은 이름이 이미 있습니다')); return }
    if (e && trip.members.some((x) => x.id !== m.id && same(x.email, e))) { toast(tr('이미 들어 있는 이메일입니다')); return }
    const changed = !same(m.email, e) && Boolean(m.email || e)
    mutate(trip.id, (t) => { const x = t.members.find((y) => y.id === m.id); if (x) { x.name = n; x.email = e || undefined } })
    setRenaming(undefined)
    if (!changed) return
    // 주인이 아니거나 함께 편집 전이면 목록의 이메일만 바꾼다 (초대는 '초대' 버튼으로)
    if (p.me || !owner || !fileId || !role || !driveConfigured) { toast(e ? tr('이메일을 바꿨습니다') : tr('이메일을 지웠습니다')); return }
    if (p.editor && p.editor.role !== 'owner') { await ensureToken(); await removeEditor(fileId, p.editor.id) }
    if (e) { await sendInvite(e, n); toast(tr('이메일을 바꾸고 새 이메일로 편집 권한을 줬습니다. 초대장을 보내세요')) }
    else { await refresh(); toast(p.editor ? tr('이메일을 지우고 편집 권한을 거뒀습니다') : tr('이메일을 지웠습니다')) }
  })
  const saveInvite = () => run(async () => {
    if (!inviting) return
    const e = inviting.email.trim()
    if (!/^\S+@\S+\.\S+$/.test(e)) { toast(tr('이메일 주소를 확인하세요')); return }
    mutate(trip.id, (t) => { const m = t.members.find((x) => x.id === inviting.id); if (m) m.email = e })
    setInviting(undefined)
    await sendInvite(e, trip.members.find((x) => x.id === inviting.id)?.name ?? e)
    toast(tr('편집 권한을 줬습니다. 초대장을 보내세요'))
  })

  const statusOf = (p: Person) => {
    if (p.me) return p.editor ? tr('나 · 여행 주인') : tr('여행을 만든 사람')
    if (p.editor && !p.member) return tr('편집 가능 · 동행 목록에는 없음')
    if (p.editor) return tr('함께 편집 중')
    // 권한 목록을 받았는데 이 이메일이 없으면: 목록만 바뀌고 공유가 안 된 것 (아래 '다시 공유' 버튼)
    if (p.member?.email && role && editors) return tr('편집 권한 없음 · 이 이메일로는 파일이 안 보입니다')
    if (p.member?.email) return role ? tr('초대함 · 권한은 Drive 연결 뒤 확인') : tr('이메일만 있음 · 아직 초대 안 함')
    return tr('이름만 · 예산 나누기와 준비물 담당에 쓰임')
  }

  return (
    <Sheet open={open} onClose={onClose} title={tr('동행 관리')}>
      <div className="stack">
        {fileId && sent.length > 0 && <InviteSend title={trip.title} link={joinLink(fileId, trip.title)} people={sent} onDone={() => setSent([])} />}
        <div className="list people">
          {people.map((p) => {
            const m = p.member
            const key = m?.id ?? p.editor!.id
            const label = m?.name ?? p.editor?.name ?? p.editor?.email ?? ''
            return (
              <div key={key} className="person-row">
                {m ? <Avatar m={m} /> : <span className="avatar ghost"><Users size={14} /></span>}
                <span className="grow">
                  {renaming && m && renaming.id === m.id ? (
                    <span className="person-edit">
                      <input className="input" autoFocus aria-label={tr('이름')} value={renaming.name} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && saveEdit(p)} />
                      <input className="input" type="email" inputMode="email" aria-label={tr('이메일')} placeholder={tr('Google 이메일 (선택)')} value={renaming.email} onChange={(e) => setRenaming({ ...renaming, email: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && saveEdit(p)} />
                      {!p.me && owner && role && (m.email ?? '').trim().toLowerCase() !== renaming.email.trim().toLowerCase() && <small className="hint">{renaming.email.trim() ? tr('저장하면 새 이메일로 편집 권한을 주고, 예전 이메일의 권한은 거둡니다') : tr('저장하면 이 사람의 편집 권한을 거둡니다')}</small>}
                      <span className="row">
                        <button className="btn btn-ghost" onClick={() => setRenaming(undefined)}>{tr('취소')}</button>
                        <button className="btn btn-primary" disabled={busy} onClick={() => saveEdit(p)}><Check size={16} />{tr('저장')}</button>
                      </span>
                    </span>
                  ) : (
                    <b>{label}{m && <button className="name-edit" onClick={() => { setInviting(undefined); setRenaming({ id: m.id, name: m.name, email: m.email ?? '' }) }} aria-label={tr('{0} 이름·이메일 고치기', m.name)}><Pencil size={13} /></button>}</b>
                  )}
                  {!(renaming && m && renaming.id === m.id) && <small>{[m?.email ?? p.editor?.email, statusOf(p)].filter(Boolean).join(' · ')}</small>}
                  {!p.me && !p.editor && m?.email && role && editors && owner && (
                    <button className="btn btn-primary" style={{ marginTop: 6, alignSelf: 'flex-start' }} disabled={busy}
                      onClick={() => run(async () => { await sendInvite(m.email!, m.name); toast(tr('{0} 님에게 편집 권한을 줬습니다', m.name)) })}>{tr('다시 공유')}</button>
                  )}
                  {inviting && m && inviting.id === m.id && (
                    <span className="input-btn" style={{ marginTop: 6 }}>
                      <input className="input" type="email" inputMode="email" autoFocus placeholder={tr('{0} 님의 Google 계정 이메일', m.name)} value={inviting.email}
                        onChange={(e) => setInviting({ id: m.id, email: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && saveInvite()} />
                      <button className="btn btn-primary" disabled={busy} onClick={saveInvite}>{tr('초대')}</button>
                    </span>
                  )}
                </span>
                {/* 이름만 있는 동행: 이메일 넣고 초대 / 편집자만 있는 사람: 동행 목록에 넣기 */}
                {m && !p.me && !p.editor && owner && driveConfigured && inviting?.id !== m.id && (
                  <button className="icon-btn" disabled={busy} aria-label={tr('{0} 님 초대', m.name)}
                    onClick={() => (m.email ? run(async () => { await sendInvite(m.email!, m.name) }) : setInviting({ id: m.id, email: '' }))}>
                    <Mail size={18} />
                  </button>
                )}
                {!m && p.editor && <button className="icon-btn" onClick={() => adopt(p.editor!)} aria-label={tr('{0} 님을 동행 목록에 넣기', label)}><UserPlus size={18} /></button>}
                {!p.me && (m || (p.editor && p.editor.role !== 'owner' && owner)) && (
                  <button className="icon-btn" disabled={busy} onClick={() => remove(p)} aria-label={tr('{0} 빼기', label)}><X size={18} /></button>
                )}
              </div>
            )
          })}
        </div>

        <div className="person-add stacked">
          <input className="input" placeholder={tr('이름')} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
          <input className="input" type="email" inputMode="email" placeholder={tr('Google 이메일 (선택)')} value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
          <button className="btn btn-primary" disabled={busy || (!name.trim() && !email.includes('@'))} onClick={add}><UserPlus size={18} />{email.includes('@') ? tr('넣고 초대') : tr('추가')}</button>
        </div>
        <p className="hint" style={{ marginTop: -6 }}>
          {!driveConfigured ? tr('이름으로 넣은 동행은 예산 나누기와 준비물 담당에 쓰입니다.')
            : owner ? tr('이메일을 넣으면 그 Google 계정에 편집 권한을 주고, trj 링크가 담긴 초대장을 보낼 수 있습니다. 이름만 넣으면 예산 나누기와 준비물 담당에만 쓰입니다.')
            : tr('초대받아 함께 고치는 여행입니다. 이름은 넣을 수 있지만, 다른 사람 초대는 여행 주인이 할 수 있습니다.')}
        </p>
        {driveConfigured && owner && (fileId && role
          ? <>
              <button className="btn btn-ghost btn-block" onClick={async () => {
                // 카카오톡 등으로 보낼 때 링크만 가지 않게 한 줄 소개와 함께
                const link = joinLink(fileId, trip.title), text = tr('{0} 일정을 trj에서 함께해요!', trip.title)
                if (navigator.share) { try { await navigator.share({ title: trip.title, text, url: link }); return } catch { /* 닫으면 복사로 */ } }
                copy(`${text}\n${link}`, tr('초대 링크를 복사했습니다'))
              }}><Link2 size={18} />{tr('초대 링크 보내기')}</button>
              <p className="hint" style={{ marginTop: -6 }}>{tr('이메일 없이 링크만 보내도 됩니다. 받은 사람이 자기 Google 계정으로 참여를 요청하면 여행 화면 위에 요청이 뜨고, 허용을 누르면 편집 권한을 주고 동행으로 넣습니다.')}</p>
            </>
          : <button className="btn btn-ghost btn-block" disabled={busy} onClick={() => run(async () => { await ensureToken(); await startSharing(trip.id); toast(tr('초대 링크를 만들었습니다. 아래 버튼으로 복사하세요')) })}><Link2 size={18} />{tr('링크로 초대하기')}</button>)}
        {role && !live && <p className="hint">{tr('지금은 Drive에 연결되어 있지 않아 편집 권한을 확인할 수 없습니다. 위쪽 저장 상태 버튼으로 다시 연결하세요.')}</p>}
        {trip.members.length > 1 && <Groups trip={trip} />}
      </div>
    </Sheet>
  )
}

/**
 * 따로 다니는 그룹: 같은 여행 안에서 며칠 동안 나뉘어 움직일 때 쓴다.
 * 그룹을 만들면 일정 탭에 전체 / 그룹 탭이 생기고, 지출을 나눌 사람 기본값이 그 그룹 사람들이 된다.
 */
function Groups({ trip }: { trip: Trip }) {
  const mutate = useStore((s) => s.mutate)
  const groups = trip.groups ?? []
  /** 만들거나 고치는 중인 그룹 (id가 없으면 새 그룹) */
  const [d, setD] = useState<{ id?: string; name: string; members: string[] }>()
  const nameOf = (id: string) => trip.members.find((m) => m.id === id)?.name
  const toggle = (id: string) => setD((x) => x && { ...x, members: x.members.includes(id) ? x.members.filter((m) => m !== id) : [...x.members, id] })
  const save = () => {
    if (!d) return
    const name = d.name.trim()
    if (!name) { toast(tr('그룹 이름을 넣으세요')); return }
    if (!d.members.length) { toast(tr('그룹에 넣을 사람을 고르세요')); return }
    if (groups.some((g) => g.name === name && g.id !== d.id)) { toast(tr('같은 이름의 그룹이 이미 있습니다')); return }
    mutate(trip.id, (t) => {
      if (d.id) { const g = t.groups?.find((x) => x.id === d.id); if (g) { g.name = name; g.members = d.members } }
      else (t.groups ??= []).push(newGroup(t, name, d.members))
    })
    toast(d.id ? tr('그룹을 고쳤습니다') : tr('{0} 그룹을 만들었습니다. 일정 탭 위에서 그룹별로 볼 수 있습니다', name))
    setD(undefined)
  }
  const drop = (g: Group) => {
    if (!confirm(tr('{0} 그룹을 지울까요? 이 그룹 일정은 모두의 일정으로 바뀝니다', g.name))) return
    mutate(trip.id, (t) => removeGroup(t, g.id))
    toast(tr('{0} 그룹을 지웠습니다', g.name))
  }

  return (
    <div className="field"><span>{tr('따로 다니는 그룹')}</span>
      {groups.length > 0 && (
        <div className="list people">
          {groups.map((g) => (
            <div key={g.id} className="person-row">
              <span className="avatar" style={{ background: g.color }} aria-hidden="true">{g.name.slice(0, 1)}</span>
              <span className="grow"><b>{g.name}</b><small>{g.members.map(nameOf).filter(Boolean).join(', ')}</small></span>
              <button className="icon-btn" onClick={() => setD({ id: g.id, name: g.name, members: [...g.members] })} aria-label={tr('{0} 그룹 고치기', g.name)}><Pencil size={16} /></button>
              <button className="icon-btn" onClick={() => drop(g)} aria-label={tr('{0} 그룹 지우기', g.name)}><X size={18} /></button>
            </div>
          ))}
        </div>
      )}
      {d ? (
        <div className="stack" style={{ marginTop: 8 }}>
          <input className="input" autoFocus placeholder={tr('예: 끄라비팀')} value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && save()} />
          <div className="chips">
            {trip.members.map((m) => <button type="button" key={m.id} className="chip" aria-pressed={d.members.includes(m.id)} onClick={() => toggle(m.id)}>{m.name}</button>)}
          </div>
          <div className="row">
            <button className="btn btn-ghost" onClick={() => setD(undefined)}>{tr('취소')}</button>
            <button className="btn btn-primary" onClick={save}>{d.id ? tr('변경 내용 저장') : tr('그룹 만들기')}</button>
          </div>
        </div>
      ) : (
        <>
          <button className="btn btn-ghost btn-block" style={{ marginTop: groups.length ? 8 : 0 }} onClick={() => setD({ name: '', members: [] })}><Plus size={18} />{tr('그룹 만들기')}</button>
          {!groups.length && <small className="hint" style={{ marginTop: 6 }}>{tr('며칠 동안 나뉘어 다닌다면 그룹을 만드세요. 일정은 그룹별로 보이고, 지출은 그 그룹 사람끼리 나눕니다.')}</small>}
        </>
      )}
    </div>
  )
}
