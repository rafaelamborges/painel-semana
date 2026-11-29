import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { useFamily } from '../context/FamilyContext'
import { supabase } from '../lib/supabase'

// Painel privado de métricas agregadas da plataforma Compasso.
// Acesso restrito a sysadmins — a UI só renderiza se o membro autenticado for
// sysadmin, e a RPC no banco faz checagem independente também. Nenhum dado
// pessoal aparece aqui, só contagens agregadas.
export default function PainelFundadora() {
  const { myAccessRole } = useFamily()
  const [metrics, setMetrics] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (myAccessRole !== 'sysadmin') return
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myAccessRole])

  async function load() {
    setLoading(true)
    setError('')
    const { data, error: err } = await supabase.rpc('get_founder_metrics')
    if (err) setError(err.message)
    else setMetrics(data)
    setLoading(false)
  }

  if (myAccessRole && myAccessRole !== 'sysadmin') return <Navigate to="/" replace />

  const gen = metrics?.generated_at ? new Date(metrics.generated_at).toLocaleString('pt-BR') : null

  return (
    <div className="max-w-5xl mx-auto">
      <div className="mb-6 flex items-end justify-between gap-3 flex-wrap">
        <div>
          <p className="rotulo mb-2">Visão da fundadora</p>
          <h1 className="page-title">Painel do Compasso</h1>
          {gen && <p className="apoio mt-1">Atualizado em {gen}</p>}
        </div>
        <button onClick={load} disabled={loading} className="btn-secundario">
          {loading ? 'Atualizando…' : 'Atualizar'}
        </button>
      </div>

      {error && (
        <div className="card mb-6">
          <p className="corpo text-alerta">Falha ao carregar métricas: {error}</p>
        </div>
      )}

      {loading && !metrics && <div className="card"><p className="corpo">Carregando…</p></div>}

      {metrics && (
        <div className="space-y-8">
          <Section title="Usuárias">
            <Stat label="Total" value={metrics.users.total} />
            <Stat label="Ativas 7d" value={metrics.users.active_7d} />
            <Stat label="Ativas 30d" value={metrics.users.active_30d} />
            <Stat label="Novas 7d" value={metrics.users.new_7d} />
            <Stat label="Novas 30d" value={metrics.users.new_30d} />
          </Section>

          <Section title="Famílias">
            <Stat label="Total" value={metrics.families.total} />
            <Stat label="Com membro logado" value={metrics.families.with_logged_in_member} />
            <Stat label="Com 2+ logadas" value={metrics.families.with_multiple_logged_in} />
            <Stat label="Novas 30d" value={metrics.families.new_30d} />
            <Stat label="Média de membros" value={metrics.members.avg_per_family} />
            <Stat label="Silenciosas 14d" value={metrics.silent_families_14d} tone="warn" />
          </Section>

          <Section title="Atividade">
            <Stat label="Eventos (total)" value={metrics.activity.events_total} />
            <Stat label="Eventos 7d" value={metrics.activity.events_7d} />
            <Stat label="Despesas (total)" value={metrics.activity.expenses_total} />
            <Stat label="Despesas 7d" value={metrics.activity.expenses_7d} />
            <Stat label="Overrides de guarda" value={metrics.activity.guard_swaps_overrides} />
            <Stat label="Notificações 7d" value={metrics.activity.notifications_7d} />
            <Stat label="Itens na bolsa" value={metrics.activity.bag_items_total} />
            <Stat label="Agente (eventos 7d)" value={metrics.activity.agent_events_7d} />
          </Section>

          <div className="card">
            <p className="rotulo mb-2">Nota</p>
            <p className="corpo">
              Essas métricas são agregadas (contagens) e não expõem dado pessoal de nenhuma
              família. Ficam restritas a membros com acesso <code>sysadmin</code>. Pra ver
              dado bruto, use o dashboard do Supabase.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}

function Section({ title, children }) {
  return (
    <section>
      <h2 className="section-title mb-3">{title}</h2>
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
        {children}
      </div>
    </section>
  )
}

function Stat({ label, value, tone }) {
  const color = tone === 'warn' && Number(value) > 0 ? 'text-alerta' : 'text-ink'
  return (
    <div className="card" style={{ padding: '18px 20px' }}>
      <p className="rotulo mb-2">{label}</p>
      <p className={`font-display leading-none ${color}`} style={{ fontSize: '32px', fontWeight: 300 }}>
        {value ?? '—'}
      </p>
    </div>
  )
}
