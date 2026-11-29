import { useState, useEffect, useMemo } from 'react'
import { Link } from 'react-router-dom'
import { format, isToday, isTomorrow, differenceInDays, parseISO,
  startOfMonth, endOfMonth, startOfWeek, endOfWeek, eachDayOfInterval,
  isSameMonth, addMonths, subMonths } from 'date-fns'
import { ptBR } from 'date-fns/locale'
import { useFamily } from '../context/FamilyContext'
import { supabase, isSupabaseConfigured } from '../lib/supabase'
import { isDayBeforeSwap, isSwapDay,
  getCurrentPeriodBounds, getEffectiveGuardian } from '../lib/guard'
import PerfilAtalhoCard from '../components/PerfilAtalhoCard'
import CommandBar from '../components/CommandBar'
import BlogWidget from '../components/BlogWidget'

const WEEKDAYS = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB']

export default function Dashboard() {
  const { child, family, guardPattern, guardianColors, guardianLabels, guardianHouseLabels } = useFamily()
  const [events, setEvents] = useState([])
  const [therapyAlert, setTherapyAlert] = useState(null)
  const [swaps, setSwaps] = useState([])
  const today = new Date()

  // Período atual contíguo com o mesmo guardião efetivo (respeita overrides manuais).
  // Se um dia foi marcado como ajuste manual na agenda, a mensagem do topo e os
  // cards de período precisam seguir isso em vez da rotação crua.
  const period = useMemo(() => getCurrentPeriodBounds(today, guardPattern, swaps),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [guardPattern, swaps])

  const currentGuard = period?.guardian || null
  const guardColor = currentGuard ? guardianColors[currentGuard] : null
  const guardLabel = currentGuard ? guardianLabels[currentGuard] : null

  const weekStart = period?.start || today
  const weekEnd = period?.end || today
  const cumpridos = Math.max(0, differenceInDays(today, weekStart) + 1)
  const restantes = Math.max(0, differenceInDays(weekEnd, today))

  // Próxima troca: dia seguinte ao fim do período efetivo (quando a guarda muda).
  const proximaTroca = new Date(weekEnd); proximaTroca.setDate(proximaTroca.getDate() + 1)

  // Horário da troca (formato HH:mm). Fallback 08:00 se ainda não estiver preenchido.
  const switchTime = (guardPattern?.switch_time || '08:00').slice(0, 5)

  useEffect(() => {
    if (!isSupabaseConfigured || !family) return
    loadEvents()
    checkTherapy()
    loadSwaps()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [family])

  async function loadSwaps() {
    const { data } = await supabase
      .from('guard_swaps')
      .select('id, requested_date, proposed_exchange_date, reason, status')
      .eq('family_id', family.id)
    setSwaps(data || [])
  }

  async function loadEvents() {
    const from = today.toISOString()
    const to = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 14).toISOString()
    const { data } = await supabase
      .from('calendar_events')
      .select('*')
      .eq('family_id', family.id)
      .gte('start_at', from)
      .lte('start_at', to)
      .order('start_at')
      .limit(5)
    setEvents(data || [])
  }

  async function checkTherapy() {
    const { data } = await supabase
      .from('therapy_records')
      .select('recorded_at')
      .eq('child_id', child?.id)
      .order('recorded_at', { ascending: false })
      .limit(1)
    if (!data?.length) return
    const last = new Date(data[0].recorded_at)
    const days = differenceInDays(today, last)
    // Alerta vale quando passou do limiar (10 dias) e enquanto for recente:
    // 15 dias desde quando o limiar foi cruzado (ou seja, days entre 11 e 25).
    // Depois disso vira ruído e deixa de ser mostrado.
    if (days > 10 && days <= 25) {
      setTherapyAlert({ daysAgo: days, message: `Último registro de terapia há ${days} dias.` })
    }
  }

  function formatEventDate(dateStr) {
    const d = parseISO(dateStr)
    if (isToday(d)) return `Hoje, ${format(d, 'HH:mm')}`
    if (isTomorrow(d)) return `Amanhã, ${format(d, 'HH:mm')}`
    return format(d, "dd/MM, HH:mm", { locale: ptBR })
  }

  const alertas = useMemo(() => {
    const out = []
    if (therapyAlert) {
      out.push({
        nivel: 'ATENÇÃO', cor: 'text-ink-mute',
        texto: therapyAlert.message,
      })
    }
    return out.slice(0, 2)
  }, [therapyAlert])

  return (
    <div className="max-w-[1320px] mx-auto space-y-6">
      {/* Barra do agente conversacional — fica no topo da home, atalho "/" */}
      <CommandBar />

      {/* Faixa de abertura */}
      <div className="faixa">
        <p className="rotulo mb-5">
          {format(today, "EEEE, dd 'de' MMMM 'de' yyyy", { locale: ptBR }).toUpperCase()}
        </p>
        {child && guardLabel && (
          <h1 className="display font-display" style={{ fontSize: 'clamp(30px,4.6vw,52px)', maxWidth: '16em' }}>
            {child.name} está com <em className="italic font-semibold">{guardLabel}</em> até {format(weekEnd, "EEEE", { locale: ptBR })}.
          </h1>
        )}
        {!child && (
          <h1 className="display font-display" style={{ fontSize: 'clamp(30px,4.6vw,52px)' }}>
            Duas casas. <em className="italic font-semibold">Uma só criança.</em>
          </h1>
        )}
        <div className="flex flex-wrap gap-3 mt-8">
          <Link to="/agenda" className="btn-primario">Propor troca de período</Link>
          <Link to="/bolsa" className="btn-secundario">Revisar bolsa</Link>
        </div>
      </div>

      {/* Aviso da bolsa: véspera ou dia da troca */}
      {guardPattern && (isDayBeforeSwap(today, guardPattern) || isSwapDay(today, guardPattern)) && child && (
        <Link to="/bolsa" className="card-link block">
          <p className="rotulo mb-2">Bolsa de {child.name}</p>
          <p className="font-display leading-snug tracking-tight text-ink" style={{ fontSize: '22px', fontWeight: 200 }}>
            {isSwapDay(today, guardPattern)
              ? <>Hoje é <em className="italic font-semibold">dia de troca</em>. Que tal revisar a bolsa?</>
              : <>Amanhã é <em className="italic font-semibold">dia de troca</em>. Que tal deixar a bolsa pronta?</>}
          </p>
          <span className="btn-texto mt-3">Preparar bolsa →</span>
        </Link>
      )}

      {child && (
        <div className="mb-2">
          <PerfilAtalhoCard />
        </div>
      )}

      {/* Calendário em destaque — full width, logo abaixo do perfil */}
      <div>
        <div className="flex items-baseline justify-between mb-3">
          <h2 className="section-title">Calendário</h2>
          <Link to="/agenda" className="btn-texto">Abrir agenda</Link>
        </div>
        <MiniCalendar familyId={family?.id} guardPattern={guardPattern} guardianColors={guardianColors} guardianHouseLabels={guardianHouseLabels} />
      </div>

      <div className="grid gap-5 items-start" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
        {/* Coluna 1 — Período atual + Próxima troca */}
        <div className="flex flex-col gap-5 min-w-0">
          {guardColor && (
            <div className="card">
              <p className="rotulo mb-4">Período atual</p>
              <div className="flex items-center gap-2.5 mb-2">
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: guardColor.hex }} />
                <span className="text-[20px] font-medium leading-tight text-ink">{guardLabel}</span>
              </div>
              <p className="text-[15px] font-light text-ink-body">
                De {format(weekStart, "EEE, dd/MM", { locale: ptBR })} a {format(weekEnd, "EEE, dd/MM", { locale: ptBR })} às {switchTime}.
              </p>
              <div className="flex h-[6px] rounded-full overflow-hidden mt-5">
                <div style={{ flex: cumpridos || 1, backgroundColor: guardColor.hex }} />
                <div style={{ flex: restantes || 1, backgroundColor: guardColor.hex + '40' }} />
              </div>
              <div className="flex justify-between mt-2.5 rotulo">
                <span>{cumpridos} {cumpridos === 1 ? 'DIA CUMPRIDO' : 'DIAS CUMPRIDOS'}</span>
                <span>{restantes} {restantes === 1 ? 'RESTANTE' : 'RESTANTES'}</span>
              </div>
            </div>
          )}
          <div className="card">
            <div className="flex items-baseline justify-between mb-4 gap-3">
              <p className="rotulo">Próxima troca</p>
              <Link to="/agenda" className="btn-texto">Editar</Link>
            </div>
            <p className="text-[17px] font-light leading-snug text-ink-body">
              {format(proximaTroca, "EEEE, dd/MM", { locale: ptBR })} às {switchTime}.
            </p>
          </div>
        </div>

        {/* Coluna 2 — Alertas (condicional) + próximos registros */}
        <div className="flex flex-col gap-4 min-w-0">
          {alertas.length > 0 && (
            <>
              <div className="flex items-baseline justify-between">
                <h2 className="section-title">Alertas</h2>
                <Link to="/notificacoes" className="btn-texto">Ver todos</Link>
              </div>
              {alertas.map((a, i) => (
                <Link key={i} to="/notificacoes" className="card-link">
                  <p className={`rotulo mb-2.5 ${a.cor}`}>{a.nivel}</p>
                  <p className="text-[16px] font-light leading-snug text-ink-body">{a.texto}</p>
                </Link>
              ))}
            </>
          )}

          <h2 className={`section-title ${alertas.length > 0 ? 'mt-3' : ''}`}>Próximos registros</h2>
          {events.length === 0 ? (
            <div className="card">
              <p className="corpo">Agenda limpa nos próximos 14 dias.</p>
              <Link to="/agenda" className="btn-texto mt-2">Adicionar evento</Link>
            </div>
          ) : (
            <div className="card-lista">
              {events.map(ev => {
                const evDate = parseISO(ev.start_at)
                const evGuard = guardPattern ? getEffectiveGuardian(evDate, guardPattern, swaps) : null
                const evColor = evGuard ? guardianColors[evGuard] : null
                return (
                  <div key={ev.id} className="linha-item">
                    <span className="ponto" style={{ backgroundColor: evColor?.hex || '#9896B0' }} />
                    <div className="flex-1 min-w-0">
                      <p className="text-[15px] font-normal text-ink truncate">{ev.title}</p>
                      {ev.location && <p className="apoio truncate">{ev.location}</p>}
                    </div>
                    <p className="font-mono text-[12px] text-ink-soft flex-shrink-0 text-right">{formatEventDate(ev.start_at)}</p>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      <BlogWidget />
    </div>
  )
}

function MiniCalendar({ familyId, guardPattern, guardianColors, guardianHouseLabels }) {
  const [month, setMonth] = useState(() => new Date())
  const [monthEvents, setMonthEvents] = useState([])
  const [swaps, setSwaps] = useState([])

  const monthStart = startOfMonth(month)
  const monthEnd   = endOfMonth(month)
  const gridStart  = startOfWeek(monthStart, { weekStartsOn: 0 })
  const gridEnd    = endOfWeek(monthEnd, { weekStartsOn: 0 })
  const days = useMemo(() => eachDayOfInterval({ start: gridStart, end: gridEnd }), [month])

  useEffect(() => {
    if (!familyId) return
    supabase.from('calendar_events').select('id, start_at')
      .eq('family_id', familyId)
      .gte('start_at', monthStart.toISOString())
      .lte('start_at', monthEnd.toISOString())
      .then(({ data }) => setMonthEvents(data || []))
    supabase.from('guard_swaps').select('id, requested_date, proposed_exchange_date, reason')
      .eq('family_id', familyId)
      .then(({ data }) => setSwaps(data || []))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [familyId, month])

  const eventsByDay = useMemo(() => {
    const map = new Map()
    for (const ev of monthEvents) {
      const key = format(parseISO(ev.start_at), 'yyyy-MM-dd')
      map.set(key, (map.get(key) || 0) + 1)
    }
    return map
  }, [monthEvents])

  function guardianForDay(day) {
    if (!guardPattern) return null
    return getEffectiveGuardian(day, guardPattern, swaps)
  }

  return (
    <div className="card p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2 mb-4 sm:mb-5 flex-wrap">
        <div className="flex items-center gap-1.5 sm:gap-3">
          <button onClick={() => setMonth(m => subMonths(m, 1))} className="btn-icon" aria-label="Mês anterior">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
          </button>
          <p className="font-display text-[15px] sm:text-[18px] font-normal text-ink capitalize min-w-[120px] sm:min-w-[180px] text-center" style={{ letterSpacing: '-0.01em' }}>
            {format(month, "MMMM 'de' yyyy", { locale: ptBR })}
          </p>
          <button onClick={() => setMonth(m => addMonths(m, 1))} className="btn-icon" aria-label="Próximo mês">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
          </button>
        </div>
        {guardPattern && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-mute">
            {['mother','father'].map(g => (
              <span key={g} className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: guardianColors[g]?.lightHex, border: `1.5px solid ${guardianColors[g]?.hex}` }} />
                <span className="font-normal">{guardianHouseLabels?.[g] || (g === 'mother' ? 'Casa A' : 'Casa B')}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-7 gap-1.5 mb-1.5">
        {WEEKDAYS.map((d, i) => (
          <div key={i} className="text-center rotulo py-1">{d}</div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1.5">
        {days.map((day, i) => {
          const inMonth = isSameMonth(day, month)
          const today = isToday(day)
          const guardian = inMonth ? guardianForDay(day) : null
          const color = guardian ? guardianColors[guardian] : null
          const dayEvents = eventsByDay.get(format(day, 'yyyy-MM-dd')) || 0
          return (
            <div
              key={i}
              className="rounded-lg flex items-center justify-center relative"
              style={{
                height: 'clamp(44px, 7vw, 72px)',
                backgroundColor: color ? color.lightHex : 'transparent',
                opacity: inMonth ? 1 : 0.3,
                outline: color ? `1px solid ${color.hex}20` : 'none',
                outlineOffset: '-1px',
              }}
            >
              <span
                className={today
                  ? 'w-7 h-7 rounded-full bg-bussola text-white flex items-center justify-center text-[13px] font-medium'
                  : 'text-[14px] font-normal text-ink'}
              >
                {format(day, 'd')}
              </span>
              {dayEvents > 0 && (
                <span className="absolute bottom-1.5 w-1.5 h-1.5 rounded-full bg-ink-mute" />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
