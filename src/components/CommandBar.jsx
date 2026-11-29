import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useFamily } from '../context/FamilyContext'
import { interpretCommand, executeAgentAction } from '../lib/agent'

// Barra de comando conversacional. Fica fixa no topo das páginas internas.
// Fluxo: usuário digita → interpretCommand → modal de confirmação →
// executeAgentAction → navega pra a tela certa.
export default function CommandBar() {
  const { family, child, members, getCurrentUserMember } = useFamily()
  const navigate = useNavigate()
  const inputRef = useRef(null)
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(null) // { tool, args, summary }

  // Atalho: "/" pra focar o input (ignorando quando já está digitando em outro input).
  useEffect(() => {
    function onKey(e) {
      if (e.key !== '/') return
      const tag = e.target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return
      e.preventDefault()
      inputRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  async function submit(e) {
    e?.preventDefault?.()
    if (!text.trim() || loading) return
    setLoading(true)
    setError('')
    try {
      const result = await interpretCommand({ text: text.trim(), family, child, members })
      setPending(result)
    } catch (err) {
      setError(err.message || 'Não entendi, pode reformular?')
    } finally {
      setLoading(false)
    }
  }

  async function confirm() {
    if (!pending) return
    // clarify é só uma pergunta de volta — joga no input pra o usuário completar.
    if (pending.tool === 'clarify') {
      setPending(null)
      setText('')
      setTimeout(() => inputRef.current?.focus(), 50)
      return
    }
    // out_of_scope: só fecha. Nunca executa nada.
    if (pending.tool === 'out_of_scope') {
      setPending(null)
      setText('')
      return
    }
    // send_bag_reminder tem orquestração própria na página da Bolsa; redireciona.
    if (pending.tool === 'send_bag_reminder') {
      setPending(null)
      setText('')
      navigate('/bolsa?action=reminder')
      return
    }
    setLoading(true)
    setError('')
    try {
      const result = await executeAgentAction({
        tool: pending.tool, args: pending.args,
        family, child, members, currentUserMember: getCurrentUserMember(),
      })
      setPending(null)
      setText('')
      if (result?.goto) navigate(result.goto)
    } catch (err) {
      setError(err.message || 'Não deu pra executar.')
    } finally {
      setLoading(false)
    }
  }

  function cancel() {
    setPending(null)
    setError('')
  }

  if (!family) return null

  // Placeholder encurtado em mobile pra caber no input sem ser cortado.
  const placeholder = typeof window !== 'undefined' && window.innerWidth < 640
    ? 'Peça uma ação. Ex: pai fica dia 20'
    : 'Diga o que precisa. Ex: "pai fica dia 20 e 21", "marca dentista terça 15h"'

  return (
    <>
      <form onSubmit={submit} className="w-full">
        <div className="relative">
          <input
            ref={inputRef}
            type="text"
            value={text}
            onChange={e => setText(e.target.value)}
            disabled={loading}
            placeholder={placeholder}
            className="w-full h-12 pl-10 pr-14 sm:pl-11 sm:pr-28 rounded-full border border-linha bg-white text-[14px] text-ink placeholder:text-ink-mute focus:outline-none focus:ring-2 focus:ring-bussola/30 focus:border-bussola transition disabled:opacity-60"
          />
          <svg className="w-4 h-4 absolute left-3.5 sm:left-4 top-1/2 -translate-y-1/2 text-ink-mute pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456zM16.894 20.567L16.5 21.75l-.394-1.183a2.25 2.25 0 00-1.423-1.423L13.5 18.75l1.183-.394a2.25 2.25 0 001.423-1.423l.394-1.183.394 1.183a2.25 2.25 0 001.423 1.423l1.183.394-1.183.394a2.25 2.25 0 00-1.423 1.423z" />
          </svg>
          <button
            type="submit"
            disabled={!text.trim() || loading}
            aria-label={loading ? 'Pensando' : 'Executar'}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 h-9 w-9 sm:w-auto sm:px-4 flex items-center justify-center rounded-full bg-bussola text-white text-[13px] font-medium disabled:opacity-40 hover:bg-bussola/90 transition"
          >
            {/* Em mobile mostra só seta; em sm+ mostra texto "Executar" / "Pensando…" */}
            <span className="sm:hidden">
              {loading
                ? <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" opacity="0.25"/><path d="M12 2a10 10 0 0110 10" stroke="currentColor" strokeWidth="3" strokeLinecap="round"/></svg>
                : <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7"/></svg>
              }
            </span>
            <span className="hidden sm:inline">{loading ? 'Pensando…' : 'Executar'}</span>
          </button>
        </div>
        {error && <p className="text-[12px] text-alerta mt-2 ml-4">{error}</p>}
      </form>

      {pending && (
        <ConfirmModal
          pending={pending}
          onConfirm={confirm}
          onCancel={cancel}
          loading={loading}
        />
      )}
    </>
  )
}

function ConfirmModal({ pending, onConfirm, onCancel, loading }) {
  const isClarify = pending.tool === 'clarify'
  const isOutOfScope = pending.tool === 'out_of_scope'

  const rotulo = isOutOfScope ? 'Fora do que o Compasso faz'
    : isClarify ? 'Preciso de mais detalhe'
    : 'Confirma a ação?'

  const primaryLabel = loading ? 'Executando…'
    : isOutOfScope ? 'Entendi'
    : isClarify ? 'Ok, vou reformular'
    : 'Confirmar'

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-3 sm:p-4 bg-profundo/40" onClick={onCancel}>
      <div className="bg-white w-full max-w-md p-5 sm:p-6 rounded-faixa shadow-modal max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <p className="rotulo mb-2">{rotulo}</p>
        <p className="font-display leading-snug tracking-tight text-ink whitespace-pre-wrap break-words" style={{ fontSize: 'clamp(16px, 4.5vw, 19px)', fontWeight: 200 }}>
          {pending.summary}
        </p>
        <div className="flex gap-2 mt-5">
          <button
            onClick={onConfirm}
            disabled={loading}
            className="btn-primario flex-1 disabled:opacity-40"
          >
            {primaryLabel}
          </button>
          {!isOutOfScope && (
            <button onClick={onCancel} className="btn-secundario">Cancelar</button>
          )}
        </div>
      </div>
    </div>
  )
}
