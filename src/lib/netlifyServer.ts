import crypto from 'crypto';

export const DEFAULT_NETLIFY_SITE_ID = 'd74ff113-8d23-4746-99c8-a7ab4ca3c325';
export const DEFAULT_NETLIFY_SITE_URL = 'https://sisteminhaw.netlify.app';
export const DEFAULT_NETLIFY_ADMIN_URL = 'https://app.netlify.com/projects/sisteminhaw/deploys';

export type NetlifyBadgeState = 'success' | 'building' | 'failed' | 'canceled' | 'unknown';

export interface NetlifyDeployRecord {
  id: string;
  state: string;
  branch: string;
  commitRef: string;
  title: string;
  context: string;
  errorMessage: string;
  createdAt: string;
  publishedAt: string;
  deployTimeSec: number | null;
  deployUrl: string;
  adminUrl: string;
  source: 'netlify_api' | 'webhook' | 'test';
  summaryMessages?: Array<{
    type: string;
    title: string;
    description: string;
  }>;
}

export interface NetlifyMonitorSnapshot {
  checkedAt: string;
  siteId: string;
  siteUrl: string;
  badgeStatus: NetlifyBadgeState;
  badgeLabel: string;
  healthOk: boolean;
  healthRuntime: string;
  apiTokenConfigured: boolean;
  buildHookConfigured: boolean;
  webhookSecretConfigured: boolean;
  deploys: NetlifyDeployRecord[];
  webhookEvents: NetlifyDeployRecord[];
  apiError?: string;
}

export function getNetlifySiteId(): string {
  return (process.env.NETLIFY_SITE_ID || '').trim() || DEFAULT_NETLIFY_SITE_ID;
}

export function getNetlifySiteUrl(): string {
  const configured = (process.env.NETLIFY_SITE_URL || '').trim().replace(/\/+$/, '');
  return configured || DEFAULT_NETLIFY_SITE_URL;
}

export function parseNetlifyBadgeSvg(svgText: string): {
  status: NetlifyBadgeState;
  label: string;
} {
  const normalized = (svgText || '').toLowerCase();
  if (!normalized.includes('<svg')) {
    return { status: 'unknown', label: 'Indisponível' };
  }
  if (normalized.includes('success') || normalized.includes('ready')) {
    return { status: 'success', label: 'Publicado (Success)' };
  }
  if (normalized.includes('building') || normalized.includes('deploying') || normalized.includes('enqueued')) {
    return { status: 'building', label: 'Em Build / Publicando' };
  }
  if (normalized.includes('failed') || normalized.includes('error')) {
    return { status: 'failed', label: 'Falhou (Failed)' };
  }
  if (normalized.includes('canceled') || normalized.includes('cancelled')) {
    return { status: 'canceled', label: 'Cancelado' };
  }
  return { status: 'unknown', label: 'Status Desconhecido' };
}

function asStr(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val.trim() : fallback;
}

export function normalizeNetlifyDeployPayload(
  raw: Record<string, unknown>,
  source: 'netlify_api' | 'webhook' | 'test'
): NetlifyDeployRecord {
  const id = asStr(raw.id) || asStr(raw.deploy_id) || `${source}_${Date.now()}`;
  const state = asStr(raw.state, 'unknown').toLowerCase();
  const branch = asStr(raw.branch, 'main');
  const commitRef = asStr(raw.commit_ref) || asStr(raw.commitRef);
  const title =
    asStr(raw.title) ||
    asStr(raw.commit_message) ||
    asStr(raw.name) ||
    (source === 'test' ? 'Teste manual do webhook de deploy' : 'Atualização de deploy Netlify');
  const context = asStr(raw.context, 'production');
  const errorMessage = asStr(raw.error_message) || asStr(raw.errorMessage);
  const createdAt = asStr(raw.created_at) || asStr(raw.createdAt) || new Date().toISOString();
  const publishedAt = asStr(raw.published_at) || asStr(raw.publishedAt) || asStr(raw.updated_at);
  const rawDeployTime = Number(raw.deploy_time ?? raw.deployTimeSec);
  const deployTimeSec =
    Number.isFinite(rawDeployTime) && rawDeployTime >= 0 ? Math.round(rawDeployTime) : null;
  const deployUrl =
    asStr(raw.deploy_ssl_url) ||
    asStr(raw.ssl_url) ||
    asStr(raw.deploy_url) ||
    asStr(raw.url) ||
    DEFAULT_NETLIFY_SITE_URL;
  const adminUrl =
    asStr(raw.admin_url) ||
    `${DEFAULT_NETLIFY_ADMIN_URL}/${encodeURIComponent(id)}`;

  const summary = raw.summary as { messages?: unknown } | undefined;
  const summaryMessages = Array.isArray(summary?.messages)
    ? summary!.messages
        .slice(0, 20)
        .map((m) => {
          const item = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
          return {
            type: asStr(item.type, 'info'),
            title: asStr(item.title, 'Etapa de build'),
            description: asStr(item.description),
          };
        })
        .filter((m) => m.title || m.description)
    : undefined;

  return {
    id: id.slice(0, 120),
    state: state.slice(0, 40),
    branch: branch.slice(0, 80),
    commitRef: commitRef.slice(0, 40),
    title: title.slice(0, 240),
    context: context.slice(0, 40),
    errorMessage: errorMessage.slice(0, 500),
    createdAt,
    publishedAt,
    deployTimeSec,
    deployUrl,
    adminUrl,
    source,
    summaryMessages,
  };
}

function timingSafeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyNetlifyWebhookAuth(params: {
  secret?: string;
  headerSecret?: string;
  queryToken?: string;
  jwsHeader?: string;
  rawBody?: string;
}): boolean {
  const secret = (params.secret || '').trim();
  if (!secret) return true;

  if (params.headerSecret && timingSafeMatch(params.headerSecret.trim(), secret)) {
    return true;
  }
  if (params.queryToken && timingSafeMatch(params.queryToken.trim(), secret)) {
    return true;
  }

  // Optional Netlify JWS verification (X-Webhook-Signature: header.payload.signature)
  const jws = (params.jwsHeader || '').trim();
  if (jws) {
    const parts = jws.split('.');
    if (parts.length === 3) {
      const [headB64, payloadB64, sigB64] = parts;
      try {
        const expected = crypto
          .createHmac('sha256', secret)
          .update(`${headB64}.${payloadB64}`)
          .digest();
        const provided = Buffer.from(sigB64, 'base64url');
        if (expected.length === provided.length && crypto.timingSafeEqual(expected, provided)) {
          if (params.rawBody) {
            const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
              sha256?: string;
            };
            if (payload.sha256) {
              const bodyHash = crypto.createHash('sha256').update(params.rawBody).digest('hex');
              return timingSafeMatch(payload.sha256, bodyHash);
            }
          }
          return true;
        }
      } catch {
        return false;
      }
    }
  }

  return false;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 5000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchNetlifyMonitorSnapshot(params: {
  webhookEvents: NetlifyDeployRecord[];
}): Promise<NetlifyMonitorSnapshot> {
  const siteId = getNetlifySiteId();
  const siteUrl = getNetlifySiteUrl();
  const accessToken = (process.env.NETLIFY_ACCESS_TOKEN || '').trim();
  const buildHookUrl = (process.env.NETLIFY_BUILD_HOOK_URL || '').trim();
  const webhookSecret = (process.env.NETLIFY_WEBHOOK_SECRET || '').trim();

  const badgeUrl = `https://api.netlify.com/api/v1/badges/${encodeURIComponent(siteId)}/deploy-status`;

  const [badgeRes, healthRes, deploysRes] = await Promise.allSettled([
    fetchWithTimeout(badgeUrl, { cache: 'no-store' }, 4500),
    fetchWithTimeout(`${siteUrl}/api/health`, { cache: 'no-store' }, 4500),
    accessToken
      ? fetchWithTimeout(
          `https://api.netlify.com/api/v1/sites/${encodeURIComponent(siteId)}/deploys?per_page=10`,
          {
            headers: { Authorization: `Bearer ${accessToken}` },
            cache: 'no-store',
          },
          5500
        )
      : Promise.resolve(null),
  ]);

  let badgeStatus: NetlifyBadgeState = 'unknown';
  let badgeLabel = 'Não verificado';
  if (badgeRes.status === 'fulfilled' && badgeRes.value && badgeRes.value.ok) {
    const svg = await badgeRes.value.text();
    const parsed = parseNetlifyBadgeSvg(svg);
    badgeStatus = parsed.status;
    badgeLabel = parsed.label;
  }

  let healthOk = false;
  let healthRuntime = 'indisponível';
  if (healthRes.status === 'fulfilled' && healthRes.value && healthRes.value.ok) {
    try {
      const hJson = (await healthRes.value.json()) as { status?: string; runtime?: string };
      healthOk = hJson.status === 'ok';
      healthRuntime = hJson.runtime || 'netlify';
    } catch {
      healthOk = false;
    }
  }

  let deploys: NetlifyDeployRecord[] = [];
  let apiError: string | undefined;
  if (accessToken) {
    if (deploysRes.status === 'fulfilled' && deploysRes.value) {
      if (deploysRes.value.ok) {
        try {
          const list = (await deploysRes.value.json()) as unknown;
          if (Array.isArray(list)) {
            deploys = list
              .slice(0, 10)
              .map((item) =>
                normalizeNetlifyDeployPayload(
                  (item && typeof item === 'object' ? item : {}) as Record<string, unknown>,
                  'netlify_api'
                )
              );
          }
        } catch {
          apiError = 'Resposta inválida da API de deploys do Netlify.';
        }
      } else {
        apiError = `API do Netlify respondeu HTTP ${deploysRes.value.status}. Confira NETLIFY_ACCESS_TOKEN e NETLIFY_SITE_ID.`;
      }
    } else {
      apiError = 'Não foi possível consultar o histórico de deploys na API do Netlify agora.';
    }
  }

  return {
    checkedAt: new Date().toISOString(),
    siteId,
    siteUrl,
    badgeStatus,
    badgeLabel,
    healthOk,
    healthRuntime,
    apiTokenConfigured: Boolean(accessToken),
    buildHookConfigured: Boolean(buildHookUrl),
    webhookSecretConfigured: Boolean(webhookSecret),
    deploys,
    webhookEvents: params.webhookEvents.slice(0, 30),
    apiError,
  };
}

export async function fetchNetlifyDeployDetail(params: {
  deployId: string;
  webhookEvents: NetlifyDeployRecord[];
}): Promise<{
  ok: boolean;
  status: number;
  deploy?: NetlifyDeployRecord;
  error?: string;
}> {
  const cleanId = params.deployId.trim();
  if (!cleanId || !/^[a-zA-Z0-9_-]{3,120}$/.test(cleanId)) {
    return { ok: false, status: 400, error: 'ID de deploy inválido.' };
  }

  const accessToken = (process.env.NETLIFY_ACCESS_TOKEN || '').trim();
  if (accessToken) {
    try {
      const res = await fetchWithTimeout(
        `https://api.netlify.com/api/v1/deploys/${encodeURIComponent(cleanId)}`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          cache: 'no-store',
        },
        5500
      );
      if (res.ok) {
        const raw = (await res.json()) as Record<string, unknown>;
        return {
          ok: true,
          status: 200,
          deploy: normalizeNetlifyDeployPayload(raw, 'netlify_api'),
        };
      }
      return {
        ok: false,
        status: res.status,
        error: `API Netlify retornou HTTP ${res.status} ao buscar detalhes do deploy.`,
      };
    } catch {
      return {
        ok: false,
        status: 502,
        error: 'Falha de comunicação ao consultar detalhes do deploy no Netlify.',
      };
    }
  }

  const localEvent = params.webhookEvents.find((ev) => ev.id === cleanId);
  if (localEvent) {
    return { ok: true, status: 200, deploy: localEvent };
  }

  return {
    ok: false,
    status: 404,
    error: 'Configure NETLIFY_ACCESS_TOKEN no servidor para ler os logs detalhados da API Netlify.',
  };
}

export async function triggerNetlifyBuildHook(params: {
  clearCache?: boolean;
}): Promise<{
  ok: boolean;
  status: number;
  message: string;
  triggeredAt: string;
}> {
  const rawHook = (process.env.NETLIFY_BUILD_HOOK_URL || '').trim();
  const triggeredAt = new Date().toISOString();
  if (!rawHook) {
    return {
      ok: false,
      status: 412,
      message:
        'NETLIFY_BUILD_HOOK_URL não configurado no ambiente do servidor. Adicione o Build Hook nas variáveis de ambiente da Netlify.',
      triggeredAt,
    };
  }

  let targetUrl: URL;
  try {
    targetUrl = new URL(rawHook);
    if (targetUrl.protocol !== 'https:' || !targetUrl.hostname.endsWith('netlify.com')) {
      return {
        ok: false,
        status: 400,
        message: 'URL de Build Hook inválida (deve começar com https://api.netlify.com/build_hooks/).',
        triggeredAt,
      };
    }
  } catch {
    return {
      ok: false,
      status: 400,
      message: 'Formato inválido em NETLIFY_BUILD_HOOK_URL.',
      triggeredAt,
    };
  }

  if (params.clearCache) {
    targetUrl.searchParams.set('clear_cache', 'true');
  }

  try {
    const res = await fetchWithTimeout(
      targetUrl.toString(),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trigger_title: params.clearCache
            ? 'EL NATHAN INTELIGENTE — Rebuild com limpeza de cache'
            : 'EL NATHAN INTELIGENTE — Rebuild manual via Painel Admin',
        }),
      },
      6000
    );
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        message: `Netlify recusou o disparo do Build Hook (HTTP ${res.status}).`,
        triggeredAt,
      };
    }
    return {
      ok: true,
      status: 200,
      message: params.clearCache
        ? 'Build enfileirado no Netlify com limpeza de cache ativada.'
        : 'Build enfileirado no Netlify com sucesso.',
      triggeredAt,
    };
  } catch {
    return {
      ok: false,
      status: 502,
      message: 'Falha ao conectar ao Build Hook do Netlify.',
      triggeredAt,
    };
  }
}
