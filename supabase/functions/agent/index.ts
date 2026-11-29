// deno-lint-ignore-file no-explicit-any
// Compasso Agent: interpreta uma frase do usuário em uma chamada de ferramenta
// usando o Claude (Anthropic) e devolve pro cliente a ação prevista + um
// resumo legível pra confirmação. O cliente é quem executa a ação final
// (via supabase-js, com RLS), então essa EF não tem poder de escrever nada.
//
// Convenção: sempre devolve 200 com { ok: bool, ... }. Erros aplicativos
// voltam com ok=false e a mensagem legível, pra o frontend ler sem precisar
// recuperar body de uma resposta 5xx (o supabase-js esconde isso).

const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY')
const ANTHROPIC_MODEL = Deno.env.get('ANTHROPIC_MODEL') || 'claude-haiku-4-5'

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  }
}
function json(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { ...corsHeaders(), 'Content-Type': 'application/json', ...(init.headers || {}) },
  })
}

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
    description: 'Registra UMA despesa (pontual ou fixa). Use quando o usuário fala em "gastei X", "paguei Y", "registra despesa", "mensalidade da escola é Z".',
    input_schema: {
      type: 'object',
      properties: {
        title:        { type: 'string', description: 'Descrição curta da despesa.' },
        amount_cents: { type: 'integer', description: 'Valor em centavos (R$ 123,45 = 12345).' },
        date:         { type: 'string', description: 'Data da despesa YYYY-MM-DD.' },
        category:     { type: 'string', enum: ['saude', 'educacao', 'alimentacao', 'lazer', 'vestuario', 'transporte', 'moradia', 'outros'], description: 'Categoria.' },
        kind:         { type: 'string', enum: ['pontual', 'fixa'], description: 'Pontual = uma vez só. Fixa = repete todo mês.' },
        payer:        { type: 'string', enum: ['mother', 'father', 'other'], description: 'Quem pagou essa despesa.' },
        notes:        { type: 'string', description: 'Nota opcional.' },
      },
      required: ['title', 'amount_cents', 'date', 'category', 'kind'],
    },
  },
  {
    name: 'create_expenses_batch',
    description: 'Registra MÚLTIPLAS despesas de uma vez. Use quando o usuário menciona 2 ou mais despesas na mesma frase (ex: "pai pagou 220 da roupa e eu paguei 146 dos bolinhos"). Cria uma entrada por item.',
    input_schema: {
      type: 'object',
      properties: {
        expenses: {
          type: 'array',
          description: 'Lista das despesas a criar.',
          items: {
            type: 'object',
            properties: {
              title:        { type: 'string' },
              amount_cents: { type: 'integer' },
              date:         { type: 'string', description: 'YYYY-MM-DD.' },
              category:     { type: 'string', enum: ['saude', 'educacao', 'alimentacao', 'lazer', 'vestuario', 'transporte', 'moradia', 'outros'] },
              kind:         { type: 'string', enum: ['pontual', 'fixa'] },
              payer:        { type: 'string', enum: ['mother', 'father', 'other'] },
              notes:        { type: 'string' },
            },
            required: ['title', 'amount_cents', 'date', 'category', 'kind'],
          },
          minItems: 1,
        },
      },
      required: ['expenses'],
    },
  },
  {
    name: 'add_bag_item',
    description: 'Adiciona um item fixo na bolsa (acompanha a criança em toda troca). Use pra "adicionar X na bolsa", "sempre leva Y".',
    input_schema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Nome do item.' } },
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
    description: 'Use APENAS quando faltar informação crítica pra uma das ferramentas de ação funcionar (ex: usuário disse "trocar dia 20" sem dizer com quem). Faz uma pergunta curta e objetiva.',
    input_schema: {
      type: 'object',
      properties: { question: { type: 'string', description: 'A pergunta pro usuário, em português, curta e direta.' } },
      required: ['question'],
    },
  },
  {
    name: 'out_of_scope',
    description: 'Use SEMPRE que o pedido do usuário não puder ser realizado por nenhuma das outras ferramentas (perguntas gerais, conversas, previsão do tempo, receitas, piadas, assuntos jurídicos, terapia, matemática, pesquisa, qualquer coisa que não seja criar/editar/notificar dentro do Compasso). NÃO INVENTE AÇÕES NEM FAÇA PERGUNTAS CLARIFICADORAS — recusa clara.',
    input_schema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Em 2-5 palavras, o que o usuário pediu (ex: "previsão do tempo", "receita de bolo", "dica jurídica").' },
      },
      required: ['topic'],
    },
  },
]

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
    '',
    'ESCOPO (o que você faz):',
    '- Guarda: criar override manual de dias (quem fica com a criança naqueles dias).',
    '- Agenda: criar eventos na agenda da família (consultas, aniversários, compromissos).',
    '- Despesas: registrar uma ou múltiplas despesas pontuais/fixas, com responsável pagador.',
    '- Bolsa: adicionar itens fixos da bolsa, marcar itens pendentes de devolução, disparar o lembrete da bolsa.',
    '',
    'FORA DO ESCOPO (recuse SEM EXCEÇÃO):',
    '- Perguntas gerais, curiosidades, pesquisa na web, previsão do tempo, receitas, piadas, tradução, conversa.',
    '- Qualquer coisa jurídica, médica, terapêutica, educativa, financeira (cálculos, investimentos, dicas).',
    '- Modificar configurações do app, alterar membros da família, alterar perfil da criança, consultar dados existentes.',
    '- Qualquer ação que não corresponda EXATAMENTE a uma das 8 ferramentas listadas acima no escopo.',
    'Pra TUDO que não couber nas ferramentas de ação, use OBRIGATORIAMENTE out_of_scope. Nunca invente, nunca improvise, nunca faça perguntas clarificadoras sobre temas fora do escopo.',
    '',
    'Regras de interpretação:',
    '- Datas relativas ("amanhã", "sábado", "dia 20", "próxima terça", "ontem") viram ISO YYYY-MM-DD usando hoje como referência.',
    '- Se o usuário não mencionar data pra uma despesa, use hoje.',
    `- "pai" → guardian/payer="father" (${fatherName}). "mãe"/"eu" (usuário logado é provavelmente ${motherName}) → "mother".`,
    `- "Eu paguei" com usuário sendo ${motherName} → payer="mother".`,
    '- "Trocar guarda"/"override" → create_guard_override. Se faltar quem ou quando, use clarify.',
    '- Valores: "R$ 50"→5000; "220" (contexto pagamento)→22000; "146"→14600; "123,45"→12345.',
    '- MÚLTIPLAS despesas na mesma frase → create_expenses_batch (nunca create_expense repetido).',
    '- Categorize: "roupa"→vestuario; "farmácia"/"remédio"/"consulta"→saude; "escola"→educacao; "comida"/"doce"/"bolinho"→alimentacao.',
    '- Se o pedido for uma AÇÃO dentro do escopo mas estiver ambíguo (ex: "trocar dia 20" sem dizer quem), use clarify.',
    '- Se o pedido não for uma ação do escopo (ex: "me conta uma piada", "qual a previsão do tempo"), use out_of_scope — NÃO use clarify pra isso.',
    '- SEMPRE devolva uma tool_use. Nunca texto puro.',
    '- Seja literal: se o usuário não mencionou um campo opcional, deixe de fora.',
  ].join('\n')
}

function summarize(tool: string, args: any, ctx: any): string {
  const members = ctx?.members || []
  const nameOf = (role: string) => members.find((m: any) => m.role === role)?.name || (role === 'mother' ? 'a mãe' : role === 'father' ? 'o pai' : 'outro responsável')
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
    case 'create_expense': {
      const payer = args.payer ? ` pago por ${nameOf(args.payer)}` : ''
      return `Registrar ${args.kind === 'fixa' ? 'despesa fixa' : 'despesa'} "${args.title}" de ${money(args.amount_cents)} em ${fmtDate(args.date)}${payer}.`
    }
    case 'create_expenses_batch': {
      const items = (args.expenses || []).map((e: any) => {
        const payer = e.payer ? ` (${nameOf(e.payer)})` : ''
        return `• ${e.title} — ${money(e.amount_cents)}${payer}`
      }).join('\n')
      return `Registrar ${args.expenses?.length || 0} despesas:\n${items}`
    }
    case 'add_bag_item':
      return `Adicionar "${args.name}" como item fixo da bolsa.`
    case 'add_bag_return':
      return `Marcar "${args.name}" como pendente de devolução (enviado em ${fmtDate(args.sent_at)}).`
    case 'send_bag_reminder':
      return 'Disparar o lembrete da bolsa pra quem está com a guarda agora.'
    case 'clarify':
      return args.question
    case 'out_of_scope':
      return `O Compasso organiza a rotina da família em guarda compartilhada. "${args.topic}" está fora do que eu faço aqui — eu só cuido de guarda, agenda, despesas, bolsa e lembretes. Use outra ferramenta pra isso.`
    default:
      return `${tool}: ${JSON.stringify(args)}`
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders() })

  // GET: diagnóstico. Não vaza a key, só diz se tá configurada.
  if (req.method === 'GET') {
    return json({
      ok: true,
      configured: !!ANTHROPIC_API_KEY,
      key_prefix: ANTHROPIC_API_KEY ? ANTHROPIC_API_KEY.slice(0, 12) + '...' : null,
      model: ANTHROPIC_MODEL,
    })
  }

  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed', message: 'Use POST.' })

  if (!ANTHROPIC_API_KEY) {
    return json({ ok: false, error: 'config', message: 'ANTHROPIC_API_KEY não configurada no Supabase Secrets.' })
  }

  try {
    const body = await req.json().catch(() => ({}))
    const text = (body?.text ?? '').trim()
    const ctx = body?.context || {}
    if (!text) return json({ ok: false, error: 'bad_request', message: 'text obrigatório.' })

    const anthropicRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: 2048,
        system: buildSystemPrompt(ctx),
        tools: TOOLS,
        tool_choice: { type: 'any' },
        messages: [{ role: 'user', content: text }],
      }),
    })

    const data = await anthropicRes.json().catch(() => null)

    if (!anthropicRes.ok) {
      console.error('anthropic error', anthropicRes.status, JSON.stringify(data))
      const llmMsg = (data as any)?.error?.message || 'Erro desconhecido do Claude.'
      return json({
        ok: false,
        error: 'llm_failed',
        status: anthropicRes.status,
        message: `Claude API: ${llmMsg}`,
        model: ANTHROPIC_MODEL,
        raw: data,
      })
    }

    const toolBlock = (data?.content || []).find((b: any) => b.type === 'tool_use')
    if (!toolBlock) {
      console.error('no tool_use', JSON.stringify(data))
      const textBlock = (data?.content || []).find((b: any) => b.type === 'text')
      return json({
        ok: false,
        error: 'no_tool_use',
        message: textBlock?.text || 'O modelo não escolheu uma ferramenta. Tente reformular.',
        raw: data,
      })
    }

    const tool = toolBlock.name
    const args = toolBlock.input || {}
    const summary = summarize(tool, args, ctx)

    return json({ ok: true, tool, args, summary })
  } catch (e: any) {
    console.error('agent exception', e?.stack || e?.message || String(e))
    return json({
      ok: false,
      error: 'exception',
      message: e?.message || String(e),
      stack: e?.stack,
    })
  }
})
