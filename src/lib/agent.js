// Cliente do agente conversacional do Compasso. Chama a Edge Function `agent`
// pra interpretar o texto do usuário em uma ação, e expõe `executeAgentAction`
// pra executar a ação confirmada pelo usuário (com RLS, não com service role).
import { supabase } from './supabase'
import { sendBagReminder } from './bagReminder'

const CATEGORY_LABEL = {
  saude: 'Saúde', educacao: 'Educação', alimentacao: 'Alimentação',
  lazer: 'Lazer', vestuario: 'Vestuário', transporte: 'Transporte',
  moradia: 'Moradia', outros: 'Outros',
}

/**
 * Pede pro agente interpretar o texto. Devolve { tool, args, summary } ou lança erro.
 */
export async function interpretCommand({ text, family, child, members }) {
  const today = new Date()
  const context = {
    today: today.toISOString().slice(0, 10),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Recife',
    child_name: child?.name || null,
    members: (members || []).map(m => ({ name: m.name, role: m.role })),
    family_id: family?.id || null,
  }
  const { data, error } = await supabase.functions.invoke('agent', {
    body: { text, context },
  })
  // A EF agora sempre devolve 200 com { ok, ... }. Mas supabase-js só setta
  // `error` quando a EF retorna status >=400; mesmo assim data vem preenchido.
  const payload = data || (error && error.context?.response ? await error.context.response.json().catch(() => null) : null)
  if (!payload) throw new Error(error?.message || 'Falha no agente.')
  if (payload.ok === false) {
    const parts = [payload.message || payload.error || 'Erro desconhecido']
    if (payload.model) parts.push(`(modelo: ${payload.model})`)
    throw new Error(parts.join(' '))
  }
  if (!payload.tool) throw new Error('O agente não escolheu uma ação.')
  return payload
}

/**
 * Executa a ação já confirmada pelo usuário. Cada caminho faz inserts
 * client-side sob RLS: se o usuário não tem permissão, o Supabase recusa.
 */
export async function executeAgentAction({ tool, args, family, child, members, currentUserMember }) {
  const payerToMemberId = (role) => {
    if (!role || role === 'other') return currentUserMember?.id || null
    return members.find(m => m.role === role)?.id || currentUserMember?.id || null
  }

  switch (tool) {
    case 'create_guard_override': {
      const { error } = await supabase.from('guard_swaps').insert({
        family_id: family.id,
        requested_date: args.start_date,
        proposed_exchange_date: args.end_date,
        reason: `[override:${args.guardian}]${args.note ? ' ' + args.note : ''}`,
        requested_by: currentUserMember?.id || null,
        status: 'accepted',
      })
      if (error) throw new Error(error.message)
      return { ok: true, goto: '/guarda' }
    }
    case 'create_event': {
      const { error } = await supabase.from('calendar_events').insert({
        family_id: family.id,
        child_id: child?.id || null,
        title: args.title,
        description: args.description || null,
        start_at: args.start_at,
        end_at: args.end_at || null,
        location: args.location || null,
        source: 'agent',
      })
      if (error) throw new Error(error.message)
      return { ok: true, goto: '/agenda' }
    }
    case 'create_expense': {
      const { error } = await supabase.from('expenses').insert({
        family_id: family.id,
        child_id: child?.id || null,
        created_by: currentUserMember?.id || null,
        title: args.title,
        amount_cents: args.amount_cents,
        date: args.date,
        category: args.category,
        kind: args.kind,
        payer_id: payerToMemberId(args.payer),
        notes: args.notes || null,
        status: args.kind === 'fixa' ? 'ativa' : 'pendente',
      })
      if (error) throw new Error(error.message)
      return { ok: true, goto: '/despesas' }
    }
    case 'create_expenses_batch': {
      const rows = (args.expenses || []).map(e => ({
        family_id: family.id,
        child_id: child?.id || null,
        created_by: currentUserMember?.id || null,
        title: e.title,
        amount_cents: e.amount_cents,
        date: e.date,
        category: e.category,
        kind: e.kind,
        payer_id: payerToMemberId(e.payer),
        notes: e.notes || null,
        status: e.kind === 'fixa' ? 'ativa' : 'pendente',
      }))
      if (!rows.length) throw new Error('Nenhuma despesa pra criar.')
      const { error } = await supabase.from('expenses').insert(rows)
      if (error) throw new Error(error.message)
      return { ok: true, goto: '/despesas' }
    }
    case 'add_bag_item': {
      if (!child?.id) throw new Error('Nenhuma criança ativa.')
      const { error } = await supabase.from('bag_items').insert({
        family_id: family.id,
        child_id: child.id,
        name: args.name,
        active: true,
        created_by: currentUserMember?.id || null,
      })
      if (error) throw new Error(error.message)
      return { ok: true, goto: '/bolsa' }
    }
    case 'add_bag_return': {
      if (!child?.id) throw new Error('Nenhuma criança ativa.')
      const { error } = await supabase.from('bag_shipments').insert({
        family_id: family.id,
        child_id: child.id,
        name: args.name,
        sent_at: args.sent_at,
        must_return: true,
        created_by: currentUserMember?.id || null,
      })
      if (error) throw new Error(error.message)
      return { ok: true, goto: '/bolsa' }
    }
    case 'send_bag_reminder': {
      throw new Error('send_bag_reminder precisa ser executado a partir da página da Bolsa.')
    }
    default:
      throw new Error(`Ação desconhecida: ${tool}`)
  }
}

export function categoryLabel(cat) {
  return CATEGORY_LABEL[cat] || cat
}

export { sendBagReminder }
