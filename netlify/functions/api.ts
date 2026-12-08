import crypto from 'crypto';
import { GoogleGenAI, Type } from '@google/genai';

const SESSION_SIGNING_SECRET =
  (process.env.SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_SECONDS = 60 * 60 * 24;

function getConfiguredEnvPin(): string {
  return (process.env.APP_ACCESS_PIN || '').trim();
}

function verifyPinAgainstEnv(inputPin: string, envPin: string): boolean {
  const a = crypto.createHash('sha256').update(inputPin, 'utf8').digest();
  const b = crypto.createHash('sha256').update(envPin, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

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

const authRateBuckets = new Map<string, number[]>();
const AUTH_RATE_WINDOW_MS = 5 * 60_000;
const AUTH_RATE_MAX_ATTEMPTS = 15;

function getClientIp(req: Request): string {
  return (
    req.headers.get('x-nf-client-connection-ip') ||
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function isRateLimited(ip: string): boolean {
  const cutoff = Date.now() - AUTH_RATE_WINDOW_MS;
  const recent = (authRateBuckets.get(ip) || []).filter((ts) => ts > cutoff);
  authRateBuckets.set(ip, recent);
  return recent.length >= AUTH_RATE_MAX_ATTEMPTS;
}

function recordFailedAttempt(ip: string) {
  const cutoff = Date.now() - AUTH_RATE_WINDOW_MS;
  const recent = (authRateBuckets.get(ip) || []).filter((ts) => ts > cutoff);
  recent.push(Date.now());
  authRateBuckets.set(ip, recent);
}

function clearAttempts(ip: string) {
  authRateBuckets.delete(ip);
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

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const routePath =
    url.pathname
      .replace(/^\/\.netlify\/functions\/api/, '')
      .replace(/^\/api/, '') || '/';

  if (req.method === 'GET' && routePath === '/health') {
    return jsonResponse({ status: 'ok', service: 'el-nathan-inteligente', runtime: 'netlify' });
  }

  if (req.method === 'GET' && routePath === '/auth/status') {
    const envPin = getConfiguredEnvPin();
    return jsonResponse({
      pinConfigured: Boolean(envPin),
      statelessFallback: !envPin,
    });
  }

  if (req.method === 'POST' && routePath === '/auth/login-pin') {
    const ip = getClientIp(req);
    if (isRateLimited(ip)) {
      return jsonResponse(
        { error: 'Muitas tentativas incorretas de PIN. Aguarde alguns minutos e tente novamente.' },
        429
      );
    }

    let body: { pin?: unknown } = {};
    try {
      body = (await req.json()) as { pin?: unknown };
    } catch {
      return jsonResponse({ error: 'Formato JSON inválido na solicitação.' }, 400);
    }

    const cleanPin = typeof body.pin === 'string' ? body.pin.trim() : '';
    if (!cleanPin) {
      return jsonResponse({ error: 'Digite seu PIN para entrar.' }, 400);
    }

    const envPin = getConfiguredEnvPin();
    if (!envPin) {
      return jsonResponse(
        {
          error: 'APP_ACCESS_PIN não configurado no servidor Netlify. Usando modo local.',
          statelessFallback: true,
        },
        503
      );
    }

    if (!verifyPinAgainstEnv(cleanPin, envPin)) {
      recordFailedAttempt(ip);
      return jsonResponse({ error: 'PIN incorreto. Verifique e tente novamente.' }, 401);
    }

    clearAttempts(ip);
    const token = signSessionToken('elnathan_admin');
    return jsonResponse({ token, expiresIn: SESSION_TTL_SECONDS });
  }

  if (req.method === 'POST' && routePath === '/auth/claim-pin') {
    const envPin = getConfiguredEnvPin();
    if (envPin) {
      return jsonResponse(
        { error: 'O PIN de acesso já está definido. Digite o PIN para entrar.' },
        409
      );
    }
    return jsonResponse(
      {
        error: 'Defina APP_ACCESS_PIN nas variáveis do Netlify ou use o PIN local do navegador.',
        statelessFallback: true,
      },
      503
    );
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

    if (routePath === '/ai/transcribe') {
      try {
        const { audioBase64, mimeType } = (await req.json()) as {
          audioBase64?: string;
          mimeType?: string;
        };
        if (!audioBase64 || typeof audioBase64 !== 'string' || !audioBase64.trim()) {
          return jsonResponse({ error: 'Áudio não enviado.' }, 400);
        }
        if (audioBase64.length > 10_000_000) {
          return jsonResponse({ error: 'Áudio muito longo. Grave comandos mais curtos.' }, 400);
        }
        const safeMime =
          typeof mimeType === 'string' && mimeType.startsWith('audio/')
            ? mimeType.split(';')[0].trim().slice(0, 60)
            : 'audio/webm';

        const response = await ai.models.generateContent({
          model: 'gemini-3.5-transcribe',
          contents: {
            parts: [
              { inlineData: { mimeType: safeMime, data: audioBase64.trim() } },
              {
                text: 'Transcreva fielmente este comando em português do Brasil sobre viagens de transporte, nomes de motoristas, veículos (VAN, HR, VUC, MÉDIO 3/4), quilometragem e pedágios. Retorne apenas a transcrição exata.',
              },
            ],
          },
        });
        return jsonResponse({ transcript: (response.text ?? '').trim() });
      } catch {
        return jsonResponse(
          { error: 'Falha ao transcrever o áudio. Você pode digitar o comando ou tentar gravar novamente.' },
          500
        );
      }
    }

    if (routePath === '/ai/parse-trips') {
      try {
        const {
          command,
          drivers = [],
          clients = [],
          categories = ['VAN', 'HR', 'VUC', 'MÉDIO 3/4'],
          defaultTollRule = 'reembolsavel_cliente',
          todayDate,
        } = (await req.json()) as {
          command?: string;
          drivers?: DriverContextItem[];
          clients?: ClientContextItem[];
          categories?: string[];
          defaultTollRule?: string;
          todayDate?: string;
        };

        if (!command || typeof command !== 'string' || !command.trim()) {
          return jsonResponse({ error: 'Informe um comando de texto ou voz para interpretar.' }, 400);
        }
        if (command.trim().length > 4000) {
          return jsonResponse({ error: 'Comando muito longo. Limite de 4.000 caracteres por vez.' }, 400);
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

        const systemInstruction = `Você é o assistente administrativo e operacional inteligente da El Nathan Transportes (EL NATHAN INTELIGENTE).
Sua função é interpretar comandos em português (voz ou texto) para lançamento de uma ou mais viagens em sequência.
REGRAS CRÍTICAS:
1. NUNCA invente motoristas, placas ou valores financeiros. Use apenas a lista fornecida.
2. Data de referência: ${refDate}. Regra padrão de pedágio: ${safeDefaultRule}.`;

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: JSON.stringify({
            dataReferencia: refDate,
            categoriasDisponiveis: safeCategories,
            regraPadraoPedagio: safeDefaultRule,
            motoristasCadastrados: safeDrivers,
            clientesCadastrados: safeClients,
            comandoUsuario: command.trim(),
          }),
          config: {
            systemInstruction,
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

        const driverMap = new Map(safeDrivers.map((d) => [d.id, d]));
        const clientMap = new Map(safeClients.map((c) => [c.id, c]));
        const validPaidBy = new Set(['motorista', 'empresa', 'cliente']);
        const validTagOps = new Set(['Sem Parar', 'ConectCar', 'Veloe', 'Outras', 'Nenhum']);

        const sanitizedTrips = Array.isArray(parsed.trips)
          ? parsed.trips.slice(0, 30).map((t) => {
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
                  vehiclePlate =
                    vehiclePlate || vehicles[0].plate || matchedDriver.defaultPlate;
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
                    reimbursementStatus: validRules.has(rawReimb) ? rawReimb : null,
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
            })
          : [];

        return jsonResponse({
          assistantMessage:
            typeof parsed.assistantMessage === 'string'
              ? parsed.assistantMessage.trim().slice(0, 500)
              : '',
          trips: sanitizedTrips,
        });
      } catch {
        return jsonResponse(
          { error: 'Não foi possível processar o comando com a IA agora. Tente novamente.' },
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
  }

  return jsonResponse({ error: 'Rota não encontrada.' }, 404);
}
