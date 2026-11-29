// deno-lint-ignore-file no-explicit-any
// Compasso Agent: interpreta uma frase do usuário em uma chamada de ferramenta
// usando o Claude (Anthropic) e devolve pro cliente a ação prevista + um
// resumo legível pra confirmação. O cliente é quem executa a ação final
// (via supabase-js, com RLS), então essa EF não tem poder de escrever nada.
//
// Config:
//   ANTHROPIC_API_KEY   — chave do Anthropic Console (obrigatória)
//   ANTHROPIC_MODEL     — opcional, default 'claude-haiku-4-5'
//
// Entrada: { text, context: { today, timezone, child_name, members, kids, bag_items } }
// Saída:   { tool: string, args: object, summary: string, raw?: object }
//          ou { error, message } em caso de falha.

const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY')
const ANTHROPIC_MODEL = Deno.env.get('ANTHROPIC_MODEL') || 'claude-haiku-4-5'

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  }
}
function json(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { ...corsHeaders(), 'Content-Type': 'application/json', ...(init.headers || {}) },
  })
}

// Ferramentas que o agente pode "chamar". O cliente é quem executa essas
// ações. O schema é rigoroso de propósito: dias em ISO date (YYYY-MM-DD),
// valores em centavos, guardião como mother|father, etc.
const TOOLS = [
  {
    name: 'create_guard_override',
    description: 'Marca um ou mais dias específicos como sendo do responsável X, sobrescrevendo manualmente a rotação base da guarda. Use quando o usuário diz "trocar guarda", "o pai fica dia X", "a mãe fica tal dia", "override no dia Y", etc.',
    input_schema: {
      type: 'object',
      properties: {
        start_date: { type: 'string', description: 'Primeiro dia do override, formato YYYY-MM-DD.' },
        end_date:   { type: 'string', description: 'Último dia (inclusivo). Se for 1 dia só, igual ao start_date.' },
        guardian:   { type: 'string', enum: ['mother', 'father'], description: 'Quem fica com a guarda nesses dias.' },
        note:       { type: 'string', description: 'Nota curta opcional sobre o motivo da troca.' },
      },
      required: ['start_date', 'end_date', 'guardian'],
    },
  },
  {
    name: 'create_event',
    description: 'Cria um evento no calendário da família (consulta, aniversário, reunião escolar, compromisso). Use quando o usuário fala em "marcar", "agendar", "tem X no dia Y".',
    input_schema: {
      type: 'object',
      properties: {
        title:    { type: 'string', description: 'Título curto do evento.' },
        start_at: { type: 'string', description: 'Data e hora ISO 8601 com timezone, ex: "2026-11-30T14:00:00-03:00".' },
        end_at:   { type: 'string', description: 'Data e hora de fim, opcional. Mesmo formato do start_at.' },
        location: { type: 'string', description: 'Local do evento, opcional.' },
        description: { type: 'string', description: 'Descrição ou nota, opcional.' },
      },
      required: ['title', 'start_at'],
    },
  },
  {
    name: 'create_expense',
    description: 'Registra uma despesa (pontual ou fixa). Use quando o usuário fala em "gastei X", "paguei Y", "registra despesa", "mensalidade da escola é Z".',
    input_schema: {
      type: 'object',
      properties: {
        title:        { type: 'string', description: 'Descrição curta da despesa.' },
        amount_cents: { type: 'integer', description: 'Valor em centavos (R$ 123,45 = 12345).' },
        date:         { type: 'string', description: 'Data da despesa YYYY-MM-DD.' },
        category:     { type: 'string', enum: ['saude', 'educacao', 'alimentacao', 'lazer', 'vestuario', 'transporte', 'moradia', 'outros'], description: 'Categoria.' },
        kind:         { type: 'string', enum: ['pontual', 'fixa'], description: 'Pontual = uma vez só. Fixa = repete todo mês.' },
        notes:        { type: 'string', description: 'Nota opcional.' },
      },
      required: ['title', 'amount_cents', 'date', 'category', 'kind'],
    },
  },
  {
    name: 'add_bag_item',
    description: 'Adiciona um item fixo na bolsa (acompanha a criança em toda troca). Use pra "adicionar X na bolsa", "sempre leva Y".',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Nome do item.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'add_bag_return',
    description: 'Adiciona um item pendente de devolução. Use quando o usuário diz "mandei X e precisa voltar", "a Y pediu de volta", "não esquecer de devolver Z".',
    input_schema: {
      type: 'object',
      properties: {
        name:    { type: 'string' },
        sent_at: { type: 'string', description: 'Data que foi enviado YYYY-MM-DD.' },
      },
      required: ['name', 'sent_at'],
    },
  },
  {
    name: 'send_bag_reminder',
    description: 'Dispara o lembrete da bolsa pra quem está com a guarda agora (e-mail + alerta + WhatsApp copiável). Use pra "lembrar da bolsa", "manda lembrete da bolsa", "cadê a bolsa do Daniel".',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'clarify',
    description: 'Use APENAS quando faltar informação crítica pra qualquer outra ferramenta funcionar (ex: usuário disse "trocar dia 20" sem dizer com quem). Faz uma pergunta curta e objetiva.',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'A pergunta pro usuário, em português, curta e direta.' },
      },
      required: ['question'],
    },
  },
] as const

function buildSystemPrompt(ctx: any) {
  const motherName = (ctx?.members || []).find((m: any) => m.role === 'mother')?.name || 'a mãe'
  const fatherName = (ctx?.members || []).find((m: any) => m.role === 'father')?.name || 'o pai'
  const childName = ctx?.child_name || 'a criança'
  const today = ctx?.today || new Date().toISOString().slice(0, 10)
  const tz = ctx?.timezone || 'America/Recife'
  return [
    'Você é um agente operacional do Compasso, um app de co-parentalidade em guarda compartilhada.',
    `A família tem: mãe = ${motherName}, pai = ${fatherName}, criança principal = ${childName}.`,
    `Hoje é ${today}. Fuso horário local: ${tz}.`,
    'Receba o pedido do usuário em português brasileiro e escolha EXATAMENTE UMA ferramenta pra executar a ação dele.',
    'Regras:',
    '- Datas relativas ("amanhã", "sábado", "dia 20", "próxima terça") devem ser convertidas pra ISO (YYYY-MM-DD) usando a data de hoje como referência.',
    `- Quando o usuário disser "pai", mapeia pra guardian="father" (${fatherName}). "mãe" vira guardian="mother" (${motherName}).`,
    '- "Trocar guarda" / "override" → create_guard_override. Se não disser quem fica ou qual dia, use clarify pra perguntar.',
    '- Valores monetários "R$ 50", "cinquenta reais", "R$ 123,45" viram amount_cents inteiro (centavos).',
    '- Se o pedido estiver claramente ambíguo ou incompleto, use a ferramenta clarify em vez de inventar dados.',
    '- Nunca retorne texto puro: SEMPRE devolva uma tool_use.',
    '- Seja literal: se o usuário não mencionou um campo opcional, deixe de fora.',
  ].join('\n')
}

// Gera um resumo legível pra confirmação, dado o tool_use.
function summarize(tool: string, args: any, ctx: any): string {
  const members = ctx?.members || []
  const nameOf = (role: string) => members.find((m: any) => m.role === role)?.name || (role === 'mother' ? 'a mãe' : 'o pai')
  const fmtDate = (d: string) => {
    try {
      const date = new Date(d + (d.length === 10 ? 'T12:00:00' : ''))
      return date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })
    } catch { return d }
  }
  const money = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

  switch (tool) {
    case 'create_guard_override': {
      const who = nameOf(args.guardian)
      const same = args.start_date === args.end_date
      return same
        ? `Marcar ${fmtDate(args.start_date)} como dia de ${who}.`
        : `Marcar ${fmtDate(args.start_date)} a ${fmtDate(args.end_date)} como dias de ${who}.`
    }
    case 'create_event': {
      const start = new Date(args.start_at)
      const d = start.toLocaleDateString('pt-BR')
      const h = start.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      return `Criar evento "${args.title}" em ${d} às ${h}${args.location ? ' em ' + args.location : ''}.`
    }
    case 'create_expense':
      return `Registrar ${args.kind === 'fixa' ? 'despesa fixa' : 'despesa'} "${args.title}" de ${money(args.amount_cents)} em ${fmtDate(args.date)} (${args.category}).`
    case 'add_bag_item':
      return `Adicionar "${args.name}" como item fixo da bolsa.`
    case 'add_bag_return':
      return `Marcar "${args.name}" como pendente de devolução (enviado em ${fmtDate(args.sent_at)}).`
    case 'send_bag_reminder':
      return 'Disparar o lembrete da bolsa pra quem está com a guarda agora.'
    case 'clarify':
      return args.question
    default:
      return `${tool}: ${JSON.stringify(args)}`
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders() })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, { status: 405 })

  if (!ANTHROPIC_API_KEY) return json({ error: 'config', message: 'ANTHROPIC_API_KEY não configurada.' }, { status: 500 })

  try {
    const body = await req.json().catch(() => ({}))
    const text = (body?.text ?? '').trim()
    const ctx = body?.context || {}
    if (!text) return json({ error: 'bad_request', message: 'text obrigatório.' }, { status: 400 })

    const anthropicRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: 1024,
        system: buildSystemPrompt(ctx),
        tools: TOOLS,
        tool_choice: { type: 'any' },
        messages: [{ role: 'user', content: text }],
      }),
    })

    if (!anthropicRes.ok) {
      const err = await anthropicRes.text()
      console.error('anthropic error', anthropicRes.status, err)
      return json({ error: 'llm_failed', status: anthropicRes.status, message: err }, { status: 502 })
    }

    const data = await anthropicRes.json()
    const toolBlock = (data?.content || []).find((b: any) => b.type === 'tool_use')
    if (!toolBlock) {
      return json({ error: 'no_tool_use', message: 'O modelo não escolheu uma ferramenta.', raw: data }, { status: 502 })
    }

    const tool = toolBlock.name as string
    const args = toolBlock.input || {}
    const summary = summarize(tool, args, ctx)

    return json({ tool, args, summary })
  } catch (e: any) {
    console.error('agent error', e)
    return json({ error: 'exception', message: e?.message || String(e) }, { status: 500 })
  }
})
