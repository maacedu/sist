import crypto from 'crypto';
import { GoogleGenAI, Type } from '@google/genai';
import {
  fetchNetlifyDeployDetail,
  fetchNetlifyMonitorSnapshot,
  normalizeNetlifyDeployPayload,
  triggerNetlifyBuildHook,
  verifyNetlifyWebhookAuth,
  type NetlifyDeployRecord,
} from './netlifyServer';

let netlifyWebhookEvents: NetlifyDeployRecord[] = [];

const configuredSecretSeed = (process.env.GEMINI_API_KEY || '').trim();

const SESSION_SIGNING_SECRET = configuredSecretSeed
  ? crypto.createHmac('sha256', 'elnathan-netlify-session-v1').update(configuredSecretSeed).digest('hex')
  : crypto.randomBytes(32).toString('hex');
const SESSION_TTL_SECONDS = 60 * 60 * 24;

function signSessionToken(uid: string): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = { sub: uid, iat: nowSec, exp: nowSec + SESSION_TTL_SECONDS };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

function verifySessionToken(token: string): { sub: string; iat: number; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(payloadB64)
    .digest();
  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return null;
  }
  if (expectedSig.length !== providedSig.length || !crypto.timingSafeEqual(expectedSig, providedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      sub?: unknown;
      iat?: unknown;
      exp?: unknown;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      typeof parsed.sub !== 'string' ||
      !parsed.sub ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= nowSec
    ) {
      return null;
    }
    return {
      sub: parsed.sub,
      iat: typeof parsed.iat === 'number' ? parsed.iat : nowSec,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function getBrazilIsoDate(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function safeParseGeminiJson<T = Record<string, unknown>>(rawText: string): T {
  let cleaned = (rawText || '').trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
    }
    throw new Error('INVALID_AI_JSON');
  }
}

function authenticateBearer(req: Request): { uid: string } | null {
  const authHeader = req.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice('Bearer '.length).trim();
  const payload = verifySessionToken(token);
  if (!payload) return null;
  return { uid: payload.sub };
}

interface DriverContextItem {
  id: string;
  name: string;
  defaultVehicleCategory: string;
  defaultPlate: string;
  vehicles: Array<{ id: string; category: string; plate: string; model?: string }>;
}

interface ClientContextItem {
  id: string;
  name: string;
  defaultTollRule: string;
}

export async function handleServerlessApiRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const explicitApiPath = (url.searchParams.get('__apiPath') || '').trim();
  const routePath = explicitApiPath
    ? `/${explicitApiPath.replace(/^\/+/, '')}`
    : url.pathname
        .replace(/^\/\.netlify\/functions\/api/, '')
        .replace(/^\/api/, '') || '/';
  const runtimeName = process.env.VERCEL ? 'vercel' : 'netlify';

  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Webhook-Secret, X-Webhook-Signature',
      },
    });
  }

  if (req.method === 'GET' && routePath === '/health') {
    return new Response(
      JSON.stringify({ status: 'ok', service: 'el-nathan-inteligente', runtime: runtimeName }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Access-Control-Allow-Origin': '*',
        },
      }
    );
  }

  if (req.method === 'GET' && routePath === '/auth/status') {
    return jsonResponse({
      pinConfigured: false,
      directAccess: true,
    });
  }

  if (req.method === 'POST' && routePath === '/auth/direct-session') {
    const secFetchSite = (req.headers.get('sec-fetch-site') || '').trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
      return jsonResponse({ error: 'Origem não autorizada.' }, 403);
    }
    const originHeader = (req.headers.get('origin') || '').trim();
    if (originHeader) {
      try {
        const originHost = new URL(originHeader).host.toLowerCase();
        const requestHost = (
          req.headers.get('x-forwarded-host') ||
          req.headers.get('host') ||
          url.host
        )
          .split(',')[0]
          .trim()
          .toLowerCase();
        if (!requestHost || originHost !== requestHost) {
          return jsonResponse({ error: 'Origem não autorizada.' }, 403);
        }
      } catch {
        return jsonResponse({ error: 'Origem inválida.' }, 403);
      }
    }
    const token = signSessionToken('elnathan_admin');
    return jsonResponse({ token, expiresIn: SESSION_TTL_SECONDS });
  }

  if (req.method === 'POST' && routePath.startsWith('/ai/')) {
    const user = authenticateBearer(req);
    if (!user) {
      return jsonResponse({ error: 'Sessão expirada ou inválida. Entre novamente com seu PIN.' }, 401);
    }

    const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!geminiKey) {
      return jsonResponse({ error: 'Chave da API Gemini não configurada no servidor.' }, 503);
    }

    const ai = new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const sanitizeAiParsedTrips = (params: {
      rawTrips: unknown;
      safeDrivers: DriverContextItem[];
      safeClients: ClientContextItem[];
      safeDefaultRule: string;
      refDate: string;
    }) => {
      const { rawTrips, safeDrivers, safeClients, safeDefaultRule, refDate } = params;
      const driverMap = new Map(safeDrivers.map((d) => [d.id, d]));
      const clientMap = new Map(safeClients.map((c) => [c.id, c]));
      const validPaidBy = new Set(['motorista', 'empresa', 'cliente']);
      const validTagOps = new Set(['Sem Parar', 'ConectCar', 'Veloe', 'Outras', 'Nenhum']);
      const validRules = new Set([
        'reembolsavel_cliente',
        'pago_empresa',
        'adiantado_motorista',
        'acerto_separado',
      ]);

      if (!Array.isArray(rawTrips)) return [];

      return rawTrips.slice(0, 40).map((rawItem) => {
        const t = (rawItem && typeof rawItem === 'object' ? rawItem : {}) as Record<string, unknown>;
        const matchedDriver =
          typeof t.driverMatchId === 'string' ? driverMap.get(t.driverMatchId) : undefined;
        const matchedClient =
          typeof t.clientId === 'string' ? clientMap.get(t.clientId) : undefined;

        let needsVehicleClarification = Boolean(t.needsVehicleClarification);
        let vehicleCategory =
          typeof t.vehicleCategory === 'string' && t.vehicleCategory.trim()
            ? t.vehicleCategory.trim().toUpperCase().slice(0, 30)
            : null;
        if (vehicleCategory && ['3/4', 'MEDIO 3/4', 'MEDIO', 'MÉDIO'].includes(vehicleCategory)) {
          vehicleCategory = 'MÉDIO 3/4';
        }
        let vehiclePlate =
          typeof t.vehiclePlate === 'string' && t.vehiclePlate.trim()
            ? t.vehiclePlate.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 10)
            : null;
        let ambiguityReason =
          typeof t.ambiguityReason === 'string' && t.ambiguityReason.trim()
            ? t.ambiguityReason.trim().slice(0, 280)
            : null;

        const vehicles = Array.isArray(matchedDriver?.vehicles) ? matchedDriver.vehicles : [];
        if (matchedDriver) {
          if (vehicles.length > 1 && !vehicleCategory && !vehiclePlate) {
            needsVehicleClarification = true;
            ambiguityReason =
              ambiguityReason ||
              `${matchedDriver.name} possui ${vehicles.length} veículos cadastrados. Selecione qual foi utilizado.`;
          } else if (vehicles.length === 1) {
            vehicleCategory =
              vehicleCategory || vehicles[0].category || matchedDriver.defaultVehicleCategory;
            vehiclePlate = vehiclePlate || vehicles[0].plate || matchedDriver.defaultPlate;
          } else if (vehicleCategory && !vehiclePlate) {
            const foundVehicle = vehicles.find(
              (v) => v.category.toUpperCase() === vehicleCategory?.toUpperCase()
            );
            if (foundVehicle) vehiclePlate = foundVehicle.plate;
          }
        }

        const rawKm = Number(t.km);
        const km =
          Number.isFinite(rawKm) && rawKm > 0 && rawKm <= 5000
            ? Math.round((rawKm + Number.EPSILON) * 100) / 100
            : null;
        const rawDate = typeof t.tripDate === 'string' ? t.tripDate.trim() : '';
        const tripDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : refDate;
        const rawTolls = Array.isArray(t.tolls) ? t.tolls : [];
        const sanitizedTolls = rawTolls
          .slice(0, 50)
          .map((tl: unknown) => {
            if (!tl || typeof tl !== 'object') return null;
            const item = tl as Record<string, unknown>;
            const amt = Number(item.amount);
            if (!Number.isFinite(amt) || amt <= 0 || amt > 50_000) return null;
            const rawPaidBy =
              typeof item.paidBy === 'string' ? item.paidBy.trim().toLowerCase() : '';
            const rawReimb =
              typeof item.reimbursementStatus === 'string'
                ? item.reimbursementStatus.trim().toLowerCase()
                : '';
            const rawOp = typeof item.tagOperator === 'string' ? item.tagOperator.trim() : '';
            return {
              amount: Math.round((amt + Number.EPSILON) * 100) / 100,
              highway: typeof item.highway === 'string' ? item.highway.trim().slice(0, 100) : null,
              plaza: typeof item.plaza === 'string' ? item.plaza.trim().slice(0, 100) : null,
              tagOperator: validTagOps.has(rawOp) ? rawOp : null,
              paidBy: validPaidBy.has(rawPaidBy) ? rawPaidBy : null,
              reimbursementStatus: validRules.has(rawReimb) ? rawReimb : safeDefaultRule,
            };
          })
          .filter(Boolean);

        return {
          driverMatchId: matchedDriver ? matchedDriver.id : null,
          driverMatchedName: matchedDriver ? matchedDriver.name : null,
          driverMentionedName:
            typeof t.driverMentionedName === 'string'
              ? t.driverMentionedName.trim().slice(0, 80)
              : '',
          needsDriverClarification: !matchedDriver || Boolean(t.needsDriverClarification),
          vehicleCategory,
          vehiclePlate,
          needsVehicleClarification,
          clientId: matchedClient ? matchedClient.id : null,
          clientMatchedName: matchedClient ? matchedClient.name : null,
          clientMentionedName:
            typeof t.clientMentionedName === 'string'
              ? t.clientMentionedName.trim().slice(0, 100)
              : null,
          km,
          tripDate,
          tolls: sanitizedTolls,
          notes: typeof t.notes === 'string' ? t.notes.trim().slice(0, 300) : '',
          ambiguityReason,
        };
      });
    };

    if (routePath === '/ai/parse-romaneio') {
      try {
        const {
          fileBase64,
          mimeType,
          rawText,
          drivers = [],
          clients = [],
          categories = ['VAN', 'HR', 'VUC', 'MÉDIO 3/4'],
          defaultTollRule = 'reembolsavel_cliente',
          todayDate,
        } = (await req.json()) as {
          fileBase64?: string;
          mimeType?: string;
          rawText?: string;
          drivers?: DriverContextItem[];
          clients?: ClientContextItem[];
          categories?: string[];
          defaultTollRule?: string;
          todayDate?: string;
        };

        const allowedFileMimes = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
        const hasFile = typeof fileBase64 === 'string' && fileBase64.trim().length > 0;
        const hasText = typeof rawText === 'string' && rawText.trim().length > 0;

        if (!hasFile && !hasText) {
          return jsonResponse({ error: 'Envie uma foto, PDF ou texto/CSV do romaneio.' }, 400);
        }
        if (hasFile) {
          if (fileBase64!.length > 10_000_000) {
            return jsonResponse({ error: 'Arquivo muito grande. Limite máximo de 7 MB.' }, 400);
          }
          if (!mimeType || !allowedFileMimes.has(mimeType.toLowerCase())) {
            return jsonResponse(
              { error: 'Formato não suportado. Envie JPG, PNG, WEBP, PDF ou CSV/texto.' },
              400
            );
          }
        }

        const safeDrivers = Array.isArray(drivers) ? drivers.slice(0, 200) : [];
        const safeClients = Array.isArray(clients) ? clients.slice(0, 200) : [];
        const safeCategories = Array.isArray(categories)
          ? categories.slice(0, 30).map((c) => String(c).trim()).filter(Boolean)
          : ['VAN', 'HR', 'VUC', 'MÉDIO 3/4'];
        const refDate =
          typeof todayDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(todayDate)
            ? todayDate
            : getBrazilIsoDate();
        const validRules = new Set([
          'reembolsavel_cliente',
          'pago_empresa',
          'adiantado_motorista',
          'acerto_separado',
        ]);
        const safeDefaultRule = validRules.has(defaultTollRule)
          ? defaultTollRule
          : 'reembolsavel_cliente';

        const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
        if (hasFile) {
          parts.push({
            inlineData: { mimeType: mimeType!.toLowerCase(), data: fileBase64!.trim() },
          });
        }
        parts.push({
          text: `Você é o assistente operacional da El Nathan Transportes. Analise este romaneio, manifesto de carga ou planilha de rotas (como romaneios DHL) e extraia todas as viagens/rotas encontradas para conferência antes do lançamento.
Contexto cadastrado:
${JSON.stringify({
  dataReferencia: refDate,
  categoriasDisponiveis: safeCategories,
  regraPadraoPedagio: safeDefaultRule,
  motoristasCadastrados: safeDrivers,
  clientesCadastrados: safeClients,
})}
${hasText ? `\nConteúdo do romaneio/arquivo:\n${rawText!.trim().slice(0, 80_000)}` : ''}`,
        });

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: { parts },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                assistantMessage: { type: Type.STRING },
                trips: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      driverMatchId: { type: Type.STRING, nullable: true },
                      driverMatchedName: { type: Type.STRING, nullable: true },
                      driverMentionedName: { type: Type.STRING },
                      needsDriverClarification: { type: Type.BOOLEAN },
                      vehicleCategory: { type: Type.STRING, nullable: true },
                      vehiclePlate: { type: Type.STRING, nullable: true },
                      needsVehicleClarification: { type: Type.BOOLEAN },
                      clientId: { type: Type.STRING, nullable: true },
                      clientMatchedName: { type: Type.STRING, nullable: true },
                      clientMentionedName: { type: Type.STRING, nullable: true },
                      km: { type: Type.NUMBER, nullable: true },
                      tripDate: { type: Type.STRING },
                      tolls: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            amount: { type: Type.NUMBER },
                            highway: { type: Type.STRING, nullable: true },
                            plaza: { type: Type.STRING, nullable: true },
                            tagOperator: { type: Type.STRING, nullable: true },
                            paidBy: { type: Type.STRING, nullable: true },
                            reimbursementStatus: { type: Type.STRING, nullable: true },
                          },
                          required: ['amount'],
                        },
                      },
                      notes: { type: Type.STRING, nullable: true },
                      ambiguityReason: { type: Type.STRING, nullable: true },
                    },
                    required: [
                      'driverMentionedName',
                      'needsDriverClarification',
                      'needsVehicleClarification',
                      'tripDate',
                      'tolls',
                    ],
                  },
                },
              },
              required: ['assistantMessage', 'trips'],
            },
          },
        });

        const parsed = safeParseGeminiJson<{
          assistantMessage?: string;
          trips?: Array<Record<string, unknown>>;
        }>(response.text ?? '{}');

        const sanitizedTrips = sanitizeAiParsedTrips({
          rawTrips: parsed.trips,
          safeDrivers,
          safeClients,
          safeDefaultRule,
          refDate,
        });

        return jsonResponse({
          assistantMessage:
            typeof parsed.assistantMessage === 'string' && parsed.assistantMessage.trim()
              ? parsed.assistantMessage.trim().slice(0, 500)
              : `${sanitizedTrips.length} rota(s) extraída(s) do romaneio para conferência.`,
          trips: sanitizedTrips,
        });
      } catch {
        return jsonResponse(
          { error: 'Não foi possível ler o romaneio agora. Tente uma imagem/PDF mais nítida ou arquivo CSV.' },
          500
        );
      }
    }

    if (routePath === '/ai/parse-toll-receipt') {
      try {
        const { imageBase64, mimeType, rawText, todayDate } = (await req.json()) as {
          imageBase64?: string;
          mimeType?: string;
          rawText?: string;
          todayDate?: string;
        };

        const allowedImageMimes = new Set(['image/jpeg', 'image/png', 'image/webp']);
        const hasImage = typeof imageBase64 === 'string' && imageBase64.trim().length > 0;
        const hasText = typeof rawText === 'string' && rawText.trim().length > 0;
        if (!hasImage && !hasText) {
          return jsonResponse(
            { error: 'Envie uma foto/imagem do comprovante ou o texto/CSV do extrato.' },
            400
          );
        }
        if (hasImage) {
          if (imageBase64!.length > 9_000_000) {
            return jsonResponse({ error: 'Imagem muito grande. Reduza para menos de 6 MB.' }, 400);
          }
          if (!mimeType || !allowedImageMimes.has(mimeType.toLowerCase())) {
            return jsonResponse({ error: 'Formato de imagem não suportado. Use JPG, PNG ou WEBP.' }, 400);
          }
        }

        const refDate =
          typeof todayDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(todayDate)
            ? todayDate
            : getBrazilIsoDate();

        const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
        if (hasImage) {
          parts.push({
            inlineData: { mimeType: mimeType!.toLowerCase(), data: imageBase64!.trim() },
          });
        }
        const clippedText = hasText ? rawText!.trim().slice(0, 80_000) : '';
        parts.push({
          text: `Extraia todos os lançamentos individuais de pedágio deste comprovante/extrato. Data de referência: ${refDate}.${clippedText ? `\nConteúdo:\n${clippedText}` : ''}`,
        });

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: { parts },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                summary: { type: Type.STRING },
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      amount: { type: Type.NUMBER },
                      tollDate: { type: Type.STRING },
                      highway: { type: Type.STRING, nullable: true },
                      plaza: { type: Type.STRING, nullable: true },
                      tagOperator: { type: Type.STRING, nullable: true },
                      vehiclePlate: { type: Type.STRING, nullable: true },
                      receiptRef: { type: Type.STRING, nullable: true },
                    },
                    required: ['amount', 'tollDate'],
                  },
                },
              },
              required: ['summary', 'items'],
            },
          },
        });

        const parsed = safeParseGeminiJson<{
          summary?: string;
          items?: Array<Record<string, unknown>>;
        }>(response.text ?? '{}');
        const validOps = new Set(['Sem Parar', 'ConectCar', 'Veloe', 'Outras', 'Nenhum']);
        const items = Array.isArray(parsed.items)
          ? parsed.items
              .map((item) => {
                const amount = Number(item.amount);
                if (!Number.isFinite(amount) || amount <= 0 || amount > 50000) return null;
                const rawDate = typeof item.tollDate === 'string' ? item.tollDate.trim() : '';
                const tollDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : refDate;
                const rawOp = typeof item.tagOperator === 'string' ? item.tagOperator.trim() : '';
                const tagOperator = validOps.has(rawOp) ? rawOp : 'Outras';
                const plate =
                  typeof item.vehiclePlate === 'string'
                    ? item.vehiclePlate.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10)
                    : '';
                return {
                  amount: Math.round((amount + Number.EPSILON) * 100) / 100,
                  tollDate,
                  highway: typeof item.highway === 'string' ? item.highway.trim().slice(0, 100) : '',
                  plaza: typeof item.plaza === 'string' ? item.plaza.trim().slice(0, 100) : '',
                  tagOperator,
                  vehiclePlate: plate,
                  receiptRef:
                    typeof item.receiptRef === 'string' ? item.receiptRef.trim().slice(0, 120) : '',
                };
              })
              .filter(Boolean)
          : [];

        return jsonResponse({
          summary:
            typeof parsed.summary === 'string'
              ? parsed.summary.trim().slice(0, 400)
              : `${items.length} lançamento(s) identificado(s).`,
          items,
        });
      } catch {
        return jsonResponse(
          { error: 'Não foi possível ler o comprovante ou extrato agora.' },
          500
        );
      }
    }

    if (routePath === '/ai/financial-copilot') {
      try {
        const { question, summaryContext } = (await req.json()) as {
          question?: string;
          summaryContext?: Record<string, unknown>;
        };
        if (!question || typeof question !== 'string' || !question.trim()) {
          return jsonResponse({ error: 'Digite uma pergunta sobre a operação ou o financeiro.' }, 400);
        }

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Pergunta do gestor da El Nathan Transportes:
"${question.trim().slice(0, 600)}"

Dados reais consolidados da operação (JSON):
${JSON.stringify(summaryContext || {}).slice(0, 40_000)}`,
          config: {
            systemInstruction:
              'Você é o analista financeiro sênior da El Nathan Transportes (operação de entregas com motoristas agregados, cliente principal DHL, pedágios e comissões de agenciadores). Responda em português do Brasil de forma direta, clara e objetiva usando APENAS os números fornecidos no JSON. Nunca invente valores, nomes ou datas que não estejam nos dados. Sempre formate valores monetários em R$ (padrão brasileiro) e destaque números-chave ou alertas práticos em até 6 linhas curtas.',
          },
        });

        const answer = (response.text ?? '').trim();
        if (!answer) {
          return jsonResponse({ error: 'Não foi possível gerar resposta com os dados atuais.' }, 502);
        }
        return jsonResponse({ answer });
      } catch {
        return jsonResponse(
          { error: 'Não foi possível consultar o analista financeiro agora. Tente novamente em instantes.' },
          500
        );
      }
    }

    if (routePath === '/ai/reconcile-dhl') {
      try {
        const {
          fileBase64,
          mimeType,
          rawText,
          existingTrips = [],
          drivers = [],
          todayDate,
        } = (await req.json()) as {
          fileBase64?: string;
          mimeType?: string;
          rawText?: string;
          existingTrips?: Array<Record<string, unknown>>;
          drivers?: DriverContextItem[];
          todayDate?: string;
        };

        const allowedFileMimes = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
        const hasFile = typeof fileBase64 === 'string' && fileBase64.trim().length > 0;
        const hasText = typeof rawText === 'string' && rawText.trim().length > 0;

        if (!hasFile && !hasText) {
          return jsonResponse(
            { error: 'Envie uma foto, PDF ou CSV/texto do extrato ou fechamento da DHL/cliente.' },
            400
          );
        }
        if (hasFile) {
          if (fileBase64!.length > 10_000_000) {
            return jsonResponse({ error: 'Arquivo muito grande. Limite máximo de 7 MB.' }, 400);
          }
          if (!mimeType || !allowedFileMimes.has(mimeType.toLowerCase())) {
            return jsonResponse(
              { error: 'Formato não suportado. Envie JPG, PNG, WEBP, PDF ou CSV/TXT.' },
              400
            );
          }
        }

        const refDate =
          typeof todayDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(todayDate)
            ? todayDate
            : getBrazilIsoDate();

        const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
        if (hasFile) {
          parts.push({
            inlineData: { mimeType: mimeType!.toLowerCase(), data: fileBase64!.trim() },
          });
        }
        parts.push({
          text: `Você é o auditor financeiro da El Nathan Transportes. Analise este demonstrativo/extrato de fechamento do cliente (ex: DHL) e faça a conciliação rota a rota com as viagens já lançadas no sistema.
Data padrão se ausente: ${refDate}.
Classifique cada item em "conferido", "divergente" ou "nao_lancada".

Motoristas cadastrados:
${JSON.stringify(Array.isArray(drivers) ? drivers.slice(0, 150) : [])}

Viagens já lançadas no sistema:
${JSON.stringify(Array.isArray(existingTrips) ? existingTrips.slice(0, 300) : [])}
${hasText ? `\nConteúdo do extrato/fechamento:\n${rawText!.trim().slice(0, 80_000)}` : ''}`,
        });

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: { parts },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                summary: { type: Type.STRING },
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      tripDate: { type: Type.STRING },
                      driverMentionedName: { type: Type.STRING },
                      driverMatchId: { type: Type.STRING, nullable: true },
                      vehiclePlate: { type: Type.STRING, nullable: true },
                      vehicleCategory: { type: Type.STRING, nullable: true },
                      km: { type: Type.NUMBER, nullable: true },
                      statementAmount: { type: Type.NUMBER },
                      tollAmount: { type: Type.NUMBER, nullable: true },
                      status: { type: Type.STRING },
                      matchedTripId: { type: Type.STRING, nullable: true },
                      matchedTripNumber: { type: Type.STRING, nullable: true },
                      systemAmount: { type: Type.NUMBER, nullable: true },
                      note: { type: Type.STRING, nullable: true },
                    },
                    required: ['tripDate', 'driverMentionedName', 'statementAmount', 'status'],
                  },
                },
              },
              required: ['summary', 'items'],
            },
          },
        });

        const parsed = safeParseGeminiJson<{
          summary?: string;
          items?: Array<Record<string, unknown>>;
        }>(response.text ?? '{}');

        const validStatuses = new Set(['conferido', 'divergente', 'nao_lancada']);
        const items = Array.isArray(parsed.items)
          ? parsed.items
              .map((item) => {
                const statementAmount = Number(item.statementAmount);
                if (!Number.isFinite(statementAmount) || statementAmount < 0) return null;
                const rawDate = typeof item.tripDate === 'string' ? item.tripDate.trim() : '';
                const tripDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : refDate;
                const rawStatus =
                  typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';
                const status = validStatuses.has(rawStatus) ? rawStatus : 'nao_lancada';
                const kmNum = Number(item.km);
                const tollNum = Number(item.tollAmount);
                const sysNum = Number(item.systemAmount);
                return {
                  tripDate,
                  driverMentionedName:
                    typeof item.driverMentionedName === 'string'
                      ? item.driverMentionedName.trim().slice(0, 80)
                      : 'Não identificado',
                  driverMatchId:
                    typeof item.driverMatchId === 'string' && item.driverMatchId.trim()
                      ? item.driverMatchId.trim()
                      : null,
                  vehiclePlate:
                    typeof item.vehiclePlate === 'string'
                      ? item.vehiclePlate.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10)
                      : '',
                  vehicleCategory:
                    typeof item.vehicleCategory === 'string'
                      ? item.vehicleCategory.trim().slice(0, 30)
                      : '',
                  km: Number.isFinite(kmNum) && kmNum > 0 ? Math.round(kmNum) : 0,
                  statementAmount: Math.round((statementAmount + Number.EPSILON) * 100) / 100,
                  tollAmount:
                    Number.isFinite(tollNum) && tollNum > 0
                      ? Math.round((tollNum + Number.EPSILON) * 100) / 100
                      : 0,
                  status,
                  matchedTripId:
                    typeof item.matchedTripId === 'string' && item.matchedTripId.trim()
                      ? item.matchedTripId.trim()
                      : null,
                  matchedTripNumber:
                    typeof item.matchedTripNumber === 'string' && item.matchedTripNumber.trim()
                      ? item.matchedTripNumber.trim()
                      : null,
                  systemAmount:
                    Number.isFinite(sysNum) && sysNum >= 0
                      ? Math.round((sysNum + Number.EPSILON) * 100) / 100
                      : null,
                  note: typeof item.note === 'string' ? item.note.trim().slice(0, 200) : '',
                };
              })
              .filter(Boolean)
          : [];

        return jsonResponse({
          summary:
            typeof parsed.summary === 'string' && parsed.summary.trim()
              ? parsed.summary.trim().slice(0, 500)
              : `${items.length} rota(s) analisada(s) na conciliação.`,
          items,
        });
      } catch {
        return jsonResponse(
          { error: 'Não foi possível conciliar o extrato agora. Tente uma imagem/PDF mais nítida ou CSV.' },
          500
        );
      }
    }
  }

  if (req.method === 'GET' && routePath === '/netlify/monitor') {
    const user = authenticateBearer(req);
    if (!user) {
      return jsonResponse({ error: 'Sessão inválida para monitoramento.' }, 401);
    }
    const snapshot = await fetchNetlifyMonitorSnapshot({
      webhookEvents: netlifyWebhookEvents,
    });
    return jsonResponse(snapshot);
  }

  if (req.method === 'GET' && routePath.startsWith('/netlify/deploys/')) {
    const user = authenticateBearer(req);
    if (!user) {
      return jsonResponse({ error: 'Sessão inválida para consultar log.' }, 401);
    }
    const deployId = decodeURIComponent(routePath.slice('/netlify/deploys/'.length));
    const result = await fetchNetlifyDeployDetail({
      deployId,
      webhookEvents: netlifyWebhookEvents,
    });
    if (!result.ok) {
      return jsonResponse({ error: result.error }, result.status);
    }
    return jsonResponse({ deploy: result.deploy });
  }

  if (req.method === 'POST' && routePath === '/netlify/trigger-build') {
    const user = authenticateBearer(req);
    if (!user) {
      return jsonResponse({ error: 'Sessão inválida para disparar build.' }, 401);
    }
    let clearCache = false;
    try {
      const body = (await req.json()) as { clearCache?: unknown };
      clearCache = Boolean(body?.clearCache);
    } catch {
      clearCache = false;
    }
    const result = await triggerNetlifyBuildHook({ clearCache });
    if (result.ok) {
      const syntheticEvent = normalizeNetlifyDeployPayload(
        {
          id: `trigger_${Date.now()}`,
          state: 'enqueued',
          branch: 'main',
          title: clearCache
            ? 'Rebuild manual acionado (Limpar cache)'
            : 'Rebuild manual acionado via Painel Admin',
          context: 'production',
          created_at: result.triggeredAt,
        },
        'webhook'
      );
      netlifyWebhookEvents = [syntheticEvent, ...netlifyWebhookEvents].slice(0, 30);
    }
    return jsonResponse(result, result.status);
  }

  if (req.method === 'POST' && routePath === '/netlify/webhook') {
    const rawBody = await req.text();
    let parsedBody: Record<string, unknown> = {};
    try {
      const parsed = rawBody ? (JSON.parse(rawBody) as unknown) : {};
      if (parsed && typeof parsed === 'object') {
        parsedBody = parsed as Record<string, unknown>;
      }
    } catch {
      return jsonResponse({ error: 'Payload JSON inválido.' }, 400);
    }

    const authHeader = req.headers.get('authorization') || '';
    const authorized = verifyNetlifyWebhookAuth({
      secret: process.env.NETLIFY_WEBHOOK_SECRET,
      headerSecret:
        req.headers.get('x-webhook-secret') ||
        (authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : undefined),
      queryToken: url.searchParams.get('token') || undefined,
      jwsHeader: req.headers.get('x-webhook-signature') || undefined,
      rawBody,
    });
    if (!authorized) {
      return jsonResponse({ error: 'Assinatura ou token de webhook inválido.' }, 401);
    }

    const event = normalizeNetlifyDeployPayload(parsedBody, 'webhook');
    const filtered = netlifyWebhookEvents.filter(
      (item) => item.id !== event.id || item.state !== event.state
    );
    netlifyWebhookEvents = [event, ...filtered].slice(0, 30);
    return jsonResponse({ received: true, event });
  }

  if (req.method === 'POST' && routePath === '/netlify/webhook/test') {
    const user = authenticateBearer(req);
    if (!user) {
      return jsonResponse({ error: 'Sessão inválida para testar webhook.' }, 401);
    }
    const testEvent = normalizeNetlifyDeployPayload(
      {
        id: `test_${Date.now()}`,
        state: 'ready',
        branch: 'main',
        commit_ref: 'teste-webhook',
        title: 'Simulação de webhook Netlify (Deploy concluído em sisteminhaw)',
        context: 'production',
        deploy_time: 28,
        created_at: new Date().toISOString(),
        published_at: new Date().toISOString(),
      },
      'test'
    );
    netlifyWebhookEvents = [testEvent, ...netlifyWebhookEvents].slice(0, 30);
    return jsonResponse({ received: true, event: testEvent });
  }

  if (req.method === 'DELETE' && routePath === '/netlify/webhook') {
    const user = authenticateBearer(req);
    if (!user) {
      return jsonResponse({ error: 'Sessão inválida.' }, 401);
    }
    netlifyWebhookEvents = [];
    return jsonResponse({ cleared: true });
  }

  return jsonResponse({ error: 'Rota não encontrada.' }, 404);
}
