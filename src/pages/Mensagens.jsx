import { useEffect, useState, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { format, parseISO, formatDistanceToNow } from 'date-fns'
import { ptBR } from 'date-fns/locale'
import { useFamily } from '../context/FamilyContext'
import { supabase, isSupabaseConfigured } from '../lib/supabase'

// Caixa de mensagens entre responsáveis da família. Estilo e-mail: assunto +
// corpo, sem anexo. Insert dispara notification (trigger no banco).
// Aba "Recebidas" = o usuário é to_member_id. "Enviadas" = from_member_id.
export default function Mensagens() {
  const { family, members, getCurrentUserMember } = useFamily()
  const [searchParams] = useSearchParams()
  const me = getCurrentUserMember?.()

  const [tab, setTab] = useState('inbox') // inbox | sent
  const [messages, setMessages] = useState([])
  const [loading, setLoading] = useState(true)
  const [showCompose, setShowCompose] = useState(false)
  const [selected, setSelected] = useState(null)
  const [replyTo, setReplyTo] = useState(null)

  // Membros da família que podem receber mensagens (todos menos o próprio usuário)
  const recipients = useMemo(() => {
    if (!me) return []
    return members.filter(m => m.id !== me.id)
  }, [members, me])

  useEffect(() => {
    if (!isSupabaseConfigured || !family || !me) return
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [family, me, tab])

  // Realtime: atualiza quando chega mensagem nova pra mim
  useEffect(() => {
    if (!family || !me) return
    const channel = supabase
      .channel(`messages-${me.id}`)
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: `to_member_id=eq.${me.id}` },
        () => { if (tab === 'inbox') load() }
      )
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [family, me, tab]) // eslint-disable-line react-hooks/exhaustive-deps

  // Abre mensagem via ?highlight=<id> vindo do link do e-mail / notificação
  useEffect(() => {
    const highlight = searchParams.get('highlight')
    if (highlight && messages.length > 0) {
      const m = messages.find(msg => msg.id === highlight)
      if (m) openMessage(m)
    }
  }, [searchParams, messages]) // eslint-disable-line react-hooks/exhaustive-deps

  async function load() {
    setLoading(true)
    const col = tab === 'inbox' ? 'to_member_id' : 'from_member_id'
    const archivedCol = tab === 'inbox' ? 'archived_by_recipient_at' : 'archived_by_sender_at'
    const { data } = await supabase
      .from('messages')
      .select('id, subject, body, sent_at, read_at, from_member_id, to_member_id')
      .eq(col, me.id)
      .is(archivedCol, null)
      .order('sent_at', { ascending: false })
      .limit(100)
    setMessages(data || [])
    setLoading(false)
  }

  async function openMessage(msg) {
    setSelected(msg)
    if (tab === 'inbox' && !msg.read_at) {
      const nowIso = new Date().toISOString()
      await supabase.from('messages').update({ read_at: nowIso }).eq('id', msg.id)
      setMessages(prev => prev.map(m => m.id === msg.id ? { ...m, read_at: nowIso } : m))
    }
  }

  function memberName(id) {
    return members.find(m => m.id === id)?.name || '—'
  }

  async function archive(msg) {
    const col = tab === 'inbox' ? 'archived_by_recipient_at' : 'archived_by_sender_at'
    await supabase.from('messages').update({ [col]: new Date().toISOString() }).eq('id', msg.id)
    setSelected(null)
    setMessages(prev => prev.filter(m => m.id !== msg.id))
  }

  function reply(msg) {
    setReplyTo({ to: msg.from_member_id, subject: msg.subject.startsWith('Re:') ? msg.subject : `Re: ${msg.subject}` })
    setSelected(null)
    setShowCompose(true)
  }

  if (!family || !me) return null

  const unreadCount = tab === 'inbox'
    ? messages.filter(m => !m.read_at).length
    : 0

  return (
    <div className="max-w-4xl mx-auto">
      <div className="mb-6 flex items-end justify-between gap-3 flex-wrap">
        <div>
          <p className="rotulo mb-2">Entre responsáveis</p>
          <h1 className="page-title">Mensagens</h1>
        </div>
        <button onClick={() => { setReplyTo(null); setShowCompose(true) }} className="btn-primario">Nova mensagem</button>
      </div>

      <div className="flex gap-6 border-b border-linha mb-5">
        <button
          onClick={() => setTab('inbox')}
          className={`pb-3 text-[14px] font-normal transition-colors ${tab === 'inbox' ? 'text-ink border-b-2 border-bussola -mb-px' : 'text-ink-mute'}`}
        >
          Recebidas {unreadCount > 0 && <span className="ml-1 inline-block min-w-[18px] h-[18px] px-1 rounded-full bg-bussola text-white text-[11px] leading-[18px] text-center">{unreadCount}</span>}
        </button>
        <button
          onClick={() => setTab('sent')}
          className={`pb-3 text-[14px] font-normal transition-colors ${tab === 'sent' ? 'text-ink border-b-2 border-bussola -mb-px' : 'text-ink-mute'}`}
        >
          Enviadas
        </button>
      </div>

      {loading && <div className="card"><p className="corpo">Carregando…</p></div>}

      {!loading && messages.length === 0 && (
        <div className="card">
          <p className="corpo">
            {tab === 'inbox' ? 'Nenhuma mensagem recebida.' : 'Você ainda não enviou nenhuma mensagem.'}
          </p>
        </div>
      )}

      {!loading && messages.length > 0 && (
        <div className="card-lista">
          {messages.map(m => {
            const partnerId = tab === 'inbox' ? m.from_member_id : m.to_member_id
            const isUnread = tab === 'inbox' && !m.read_at
            return (
              <button
                key={m.id}
                onClick={() => openMessage(m)}
                className="linha-item hover:bg-nevoa/40 transition-colors w-full text-left"
              >
                <span className={`ponto ${isUnread ? 'bg-bussola' : 'bg-ink-mute/30'}`} />
                <div className="flex-1 min-w-0">
                  <p className={`text-[15px] truncate ${isUnread ? 'font-semibold text-ink' : 'font-normal text-ink'}`}>
                    {m.subject}
                  </p>
                  <p className="apoio truncate">
                    {tab === 'inbox' ? 'De' : 'Para'} {memberName(partnerId)} · {formatDistanceToNow(parseISO(m.sent_at), { locale: ptBR, addSuffix: true })}
                  </p>
                </div>
              </button>
            )
          })}
        </div>
      )}

      {selected && (
        <MessageModal
          message={selected}
          memberName={memberName}
          tab={tab}
          onClose={() => setSelected(null)}
          onArchive={() => archive(selected)}
          onReply={() => reply(selected)}
        />
      )}

      {showCompose && (
        <ComposeModal
          family={family}
          sender={me}
          recipients={recipients}
          initial={replyTo}
          onClose={() => { setShowCompose(false); setReplyTo(null) }}
          onSent={() => { setShowCompose(false); setReplyTo(null); if (tab === 'sent') load() }}
        />
      )}
    </div>
  )
}

function MessageModal({ message, memberName, tab, onClose, onArchive, onReply }) {
  const sent = format(parseISO(message.sent_at), "dd 'de' MMMM, HH:mm", { locale: ptBR })
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-3 sm:p-4 bg-profundo/40" onClick={onClose}>
      <div className="bg-white w-full max-w-2xl p-5 sm:p-7 rounded-faixa shadow-modal max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="flex-1 min-w-0">
            <p className="rotulo mb-2">
              {tab === 'inbox' ? `De ${memberName(message.from_member_id)}` : `Para ${memberName(message.to_member_id)}`}
            </p>
            <h2 className="font-display leading-snug tracking-tight text-ink break-words" style={{ fontSize: 'clamp(22px, 5vw, 32px)', fontWeight: 300 }}>
              {message.subject}
            </h2>
            <p className="apoio mt-1">{sent}</p>
          </div>
          <button onClick={onClose} className="btn-icon flex-shrink-0" aria-label="Fechar">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="py-5 border-y border-linha my-4">
          <p className="text-[15px] leading-[1.65] text-ink whitespace-pre-wrap break-words">{message.body}</p>
        </div>

        <div className="flex gap-2 flex-wrap">
          {tab === 'inbox' && (
            <button onClick={onReply} className="btn-primario flex-1 min-w-[140px]">Responder</button>
          )}
          <button onClick={onArchive} className="btn-secundario flex-1 min-w-[140px]">
            {tab === 'inbox' ? 'Arquivar' : 'Remover da caixa'}
          </button>
        </div>
      </div>
    </div>
  )
}

function ComposeModal({ family, sender, recipients, initial, onClose, onSent }) {
  const [toId, setToId] = useState(initial?.to || (recipients[0]?.id ?? ''))
  const [subject, setSubject] = useState(initial?.subject || '')
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  async function send() {
    const s = subject.trim()
    const b = body.trim()
    if (!toId || !s || !b) {
      setError('Preencha destinatário, assunto e mensagem.')
      return
    }
    if (s.length > 200) { setError('Assunto tem no máximo 200 caracteres.'); return }
    if (b.length > 5000) { setError('Mensagem tem no máximo 5000 caracteres.'); return }

    setSending(true)
    setError('')
    const { error: err } = await supabase.from('messages').insert({
      family_id: family.id,
      from_member_id: sender.id,
      to_member_id: toId,
      subject: s,
      body: b,
    })
    setSending(false)
    if (err) {
      setError(err.message || 'Não foi possível enviar.')
      return
    }
    onSent()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-3 sm:p-4 bg-profundo/40" onClick={onClose}>
      <div className="bg-white w-full max-w-2xl p-5 sm:p-7 rounded-faixa shadow-modal max-h-[95vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-5">
          <div>
            <p className="rotulo mb-1">Nova mensagem</p>
            <h3 className="section-title">Para outro responsável</h3>
          </div>
          <button onClick={onClose} className="btn-icon" aria-label="Fechar">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <label className="input-label">Para</label>
        <select
          value={toId}
          onChange={e => setToId(e.target.value)}
          className="input mb-4"
          disabled={sending}
        >
          {recipients.length === 0 && <option value="">Nenhum outro responsável cadastrado</option>}
          {recipients.map(r => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
        </select>

        <label className="input-label">Assunto</label>
        <input
          type="text"
          value={subject}
          onChange={e => setSubject(e.target.value)}
          placeholder="Ex: Combinado sobre o dia 20"
          maxLength={200}
          className="input mb-4"
          disabled={sending}
        />

        <label className="input-label">Mensagem</label>
        <textarea
          value={body}
          onChange={e => setBody(e.target.value)}
          placeholder="Escreva aqui."
          rows={8}
          maxLength={5000}
          className="input mb-2 resize-none"
          style={{ height: 'auto', minHeight: '160px' }}
          disabled={sending}
        />
        <p className="apoio text-right mb-4">{body.length}/5000</p>

        {error && <p className="text-[13px] text-alerta mb-3">{error}</p>}

        <div className="flex gap-2">
          <button
            onClick={send}
            disabled={sending || !toId || !subject.trim() || !body.trim()}
            className="btn-primario flex-1 disabled:opacity-40"
          >
            {sending ? 'Enviando…' : 'Enviar'}
          </button>
          <button onClick={onClose} className="btn-secundario">Cancelar</button>
        </div>
      </div>
    </div>
  )
}
