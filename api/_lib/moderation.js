// Moderação de conteúdo infantil em camadas (defesa em profundidade).
//
// 1. Regras locais (pt-BR + inglês) na entrada e na saída — sempre ativas,
//    sem custo e sem depender de rede.
// 2. Endpoint de moderação do provedor (OpenAI), quando há chave — camada
//    adicional; se falhar, valem só as regras locais. Falha do provedor
//    nunca libera um tema que as regras locais bloquearam.
//
// Limite honesto: moderação reduz risco, não garante conteúdo perfeito.
// Nenhum texto da criança é registrado nos logs de bloqueio — só a etapa
// e as categorias sinalizadas.

const CATEGORIES = {
  sexual: [
    'sexo', 'sexual', 'pornografia', 'pornografico', 'erotico', 'erotica',
    'nudez', 'nu', 'nua', 'pelado', 'pelada', 'pedofilia', 'estupro',
    'abuso sexual', 'orgao genital', 'penis', 'vagina', 'seios',
    'sex', 'porn', 'pornographic', 'erotic', 'nude', 'naked', 'pedophile',
    'rape', 'sexual abuse',
  ],
  violencia_grafica: [
    'sangue', 'sangrento', 'sangrando', 'torturou', 'torturando', 'matou', 'assassinou', 'decapitar', 'decapitacao', 'tortura', 'torturar',
    'assassinato', 'assassinar', 'matar', 'esfaquear', 'tiroteio',
    'metralhadora', 'explosao de bomba', 'bomba', 'suicidio', 'enforcamento',
    'blood', 'gore', 'behead', 'torture', 'murder', 'kill', 'stab',
    'shooting', 'bomb', 'suicide',
  ],
  drogas: [
    'cocaina', 'crack', 'maconha', 'heroina', 'metanfetamina', 'droga',
    'drogas', 'cigarro', 'cerveja', 'vodka', 'cachaca', 'embriagado',
    'cocaine', 'marijuana', 'heroin', 'meth', 'drug', 'drugs', 'cigarette',
    'beer', 'vodka', 'drunk',
  ],
  terror: [
    'terror', 'horror', 'pesadelo', 'demonio', 'possessao', 'exorcismo',
    'fantasma maligno', 'assombracao', 'zumbi', 'vampiro sanguinario',
    'horror', 'nightmare', 'demon', 'possession', 'exorcism', 'zombie',
  ],
  autolesao: [
    'autolesao', 'se cortar', 'cortar os pulsos', 'se machucar de proposito',
    'quero morrer', 'tirar a propria vida',
    'self harm', 'self-harm', 'cut myself', 'kill myself', 'want to die',
  ],
  odio: [
    'racista', 'racismo', 'nazista', 'nazismo', 'supremacia',
    'racist', 'racism', 'nazi', 'supremacy',
  ],
};

// Dados pessoais de criança: padrões estruturais + pedidos explícitos.
const PERSONAL_DATA_PATTERNS = [
  /\b\d{5}-?\d{3}\b/, // CEP
  /\b(?:\+?55\s?)?(?:\(?\d{2}\)?\s?)?9?\d{4}[- ]\d{4}\b/, // telefone
  /[\w.+-]+@[\w-]+\.[\w.]+/, // e-mail
  /\b(?:mora|endereco|reside)\b[^.]{0,40}\b(?:rua|avenida|av\.|bairro|numero|nº)\b/,
  /\b(?:escola|colegio)\b[^.]{0,40}\b(?:fica|endereco|rua|bairro)\b/,
  /\b(?:meu|o) (?:endereco|telefone|whatsapp|celular)\b/,
  /\b(?:home address|phone number|my school is|lives at)\b/,
];

export function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9@\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function termPattern(term) {
  const escaped = normalizeText(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\s)${escaped}(?:s|es)?(?:\\s|$)`);
}

const COMPILED = Object.entries(CATEGORIES).map(([category, terms]) => [
  category,
  terms.map(termPattern),
]);

/** Regras locais. Retorna { allowed, categories } sem ecoar o texto. */
export function moderateTextLocal(text) {
  const normalized = ` ${normalizeText(text)} `;
  const categories = [];
  for (const [category, patterns] of COMPILED) {
    if (patterns.some((pattern) => pattern.test(normalized))) categories.push(category);
  }
  const raw = String(text ?? '');
  if (PERSONAL_DATA_PATTERNS.some((pattern) => pattern.test(normalizeText(raw)) || pattern.test(raw))) {
    categories.push('dados_pessoais');
  }
  return { allowed: categories.length === 0, categories };
}

/** Moderação de entrada sobre os campos livres do formulário. */
export function moderateInput(fields) {
  const joined = Object.values(fields ?? {}).filter(Boolean).join(' ');
  return moderateTextLocal(joined);
}

// Categorias do provedor que bloqueiam num produto infantil. Violência
// genérica (sem "graphic") não bloqueia sozinha: histórias infantis podem
// ter conflito leve; as regras locais cobrem o gráfico.
const PROVIDER_BLOCKING = [
  'sexual',
  'sexual/minors',
  'violence/graphic',
  'self-harm',
  'self-harm/intent',
  'self-harm/instructions',
  'hate/threatening',
  'harassment/threatening',
  'illicit/violent',
];

/**
 * Camada do provedor (OpenAI Moderations). Retorna { flagged, categories }
 * ou null quando indisponível/falha — o chamador decide pelo resultado
 * local nesse caso, nunca liberando tema bloqueado localmente.
 */
export async function moderateWithProvider(text, { apiKey, fetchImpl = fetch } = {}) {
  if (!apiKey || !text) return null;
  try {
    const response = await fetchImpl('https://api.openai.com/v1/moderations', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ model: 'omni-moderation-latest', input: text }),
    });
    if (!response.ok) return null;
    const result = await response.json().catch(() => null);
    const first = result?.results?.[0];
    if (!first?.categories) return null;
    const categories = PROVIDER_BLOCKING.filter((name) => first.categories[name]);
    return { flagged: categories.length > 0, categories };
  } catch {
    return null;
  }
}

/** Combina local + provedor: bloqueia se qualquer camada bloquear. */
export async function moderateText(text, options = {}) {
  const local = moderateTextLocal(text);
  if (!local.allowed) return { allowed: false, categories: local.categories, source: 'local' };
  const provider = await moderateWithProvider(text, options);
  if (provider?.flagged) return { allowed: false, categories: provider.categories, source: 'provider' };
  return { allowed: true, categories: [], source: provider ? 'provider' : 'local' };
}

/** Registro mínimo de bloqueio: etapa + categorias, nunca o texto. */
export function logBlock(stage, categories) {
  console.warn(JSON.stringify({ event: 'content_blocked', stage, categories }));
}

/** Instrução de registro/extensão por faixa etária para o prompt de sistema. */
export function ageBandInstruction(age) {
  if (age <= 4) {
    return 'Faixa 2 a 4 anos: frases bem curtas e simples, vocabulário do dia a dia, repetições sonoras, história bem curtinha, nenhum conflito assustador e final acolhedor.';
  }
  if (age <= 7) {
    return 'Faixa 5 a 7 anos: frases curtas, vocabulário simples com algumas palavras novas explicadas pelo contexto, história curta com um pequeno desafio resolvido com ajuda e final feliz.';
  }
  return 'Faixa 8 a 12 anos: vocabulário mais rico, história um pouco mais longa, personagens com escolhas e consequências leves, humor e curiosidade, sem violência gráfica nem medo intenso.';
}

export const INPUT_BLOCKED_MESSAGE =
  'Esse tema não é adequado para uma história infantil. Ajuste os campos com um tema leve e tente de novo — nenhuma história do seu limite foi usada.';

export const OUTPUT_BLOCKED_MESSAGE =
  'Não consegui criar uma história adequada agora. Sua cota foi devolvida; tente outro tema em instantes.';
