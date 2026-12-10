import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PIN_STATE_DIR = path.resolve(__dirname, '.data');
const PIN_STATE_FILE = path.join(PIN_STATE_DIR, 'pin-auth.json');

interface ClaimedPinRecord {
  salt: string;
  hash: string;
}

interface PersistedAuthState {
  claimedPinRecord: ClaimedPinRecord | null;
  sessionSecret?: string;
}

function loadPersistedAuthState(): PersistedAuthState {
  try {
    if (fs.existsSync(PIN_STATE_FILE)) {
      const raw = fs.readFileSync(PIN_STATE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedAuthState>;
      const validPin =
        parsed.claimedPinRecord &&
        typeof parsed.claimedPinRecord.salt === 'string' &&
        typeof parsed.claimedPinRecord.hash === 'string'
          ? parsed.claimedPinRecord
          : null;
      const validSecret =
        typeof parsed.sessionSecret === 'string' && parsed.sessionSecret.length >= 32
          ? parsed.sessionSecret
          : undefined;
      return { claimedPinRecord: validPin, sessionSecret: validSecret };
    }
  } catch {
    // Fallback gracefully to in-memory state
  }
  return { claimedPinRecord: null };
}

function savePersistedAuthState(state: PersistedAuthState): void {
  try {
    fs.mkdirSync(PIN_STATE_DIR, { recursive: true });
    const tmpFile = `${PIN_STATE_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpFile, PIN_STATE_FILE);
  } catch {
    // Keep functional in RAM if disk is read-only
  }
}

const initialPersistedAuth = loadPersistedAuthState();
const fallbackSecret =
  initialPersistedAuth.sessionSecret || crypto.randomBytes(32).toString('hex');
if (!initialPersistedAuth.sessionSecret && !(process.env.SESSION_SECRET || '').trim()) {
  savePersistedAuthState({
    claimedPinRecord: initialPersistedAuth.claimedPinRecord,
    sessionSecret: fallbackSecret,
  });
}

// Server-side session signing secret (persisted fallback if SESSION_SECRET is unset)
const SESSION_SIGNING_SECRET = (process.env.SESSION_SECRET || '').trim() || fallbackSecret;
const SESSION_TTL_SECONDS = 60 * 60 * 24;

let claimedPinRecord: ClaimedPinRecord | null = initialPersistedAuth.claimedPinRecord;

function getConfiguredEnvPin(): string {
  return (process.env.APP_ACCESS_PIN || '').trim();
}

function hashPinWithScrypt(pin: string): ClaimedPinRecord {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pin, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPinWithScrypt(pin: string, record: ClaimedPinRecord): boolean {
  const derived = crypto.scryptSync(pin, record.salt, 64);
  const stored = Buffer.from(record.hash, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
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

// Initialize server-side Gemini SDK client
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

interface AuthRequest extends Request {
  user?: { uid: string };
}

const requireAuth = (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Não autorizado: token ausente.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Sessão expirada ou inválida. Entre novamente com seu PIN.' });
    return;
  }
  req.user = { uid: payload.sub };
  next();
};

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

const getBrazilIsoDate = (): string => {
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
};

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

function isTransientGeminiError(err: unknown): boolean {
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : 0;
  if ([429, 500, 502, 503, 504].includes(status)) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('fetch failed')
  );
}

async function callGeminiWithRetry<T>(
  operation: () => Promise<T>,
  options: { maxAttempts?: number; timeoutMs?: number } = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;
  const timeoutMs = options.timeoutMs ?? 35_000;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('AI_TIMEOUT')), timeoutMs);
      });
      return await Promise.race([operation(), timeoutPromise]);
    } catch (err) {
      lastError = err;
      const shouldRetry = attempt < maxAttempts && isTransientGeminiError(err);
      if (!shouldRetry) break;
      const backoffMs = 450 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw lastError;
}

// Per-user sliding window rate limiter for AI endpoints
const aiRateBuckets = new Map<string, number[]>();
const AI_RATE_WINDOW_MS = 60_000;
const AI_RATE_MAX_REQUESTS = 30;

const aiRateLimit = (req: AuthRequest, res: Response, next: NextFunction) => {
  const key = req.user?.uid || req.ip || 'anon';
  const now = Date.now();
  const cutoff = now - AI_RATE_WINDOW_MS;
  const recent = (aiRateBuckets.get(key) || []).filter((ts) => ts > cutoff);

  if (recent.length >= AI_RATE_MAX_REQUESTS) {
    res.status(429).json({
      error: 'Limite temporário de requisições de IA atingido. Aguarde alguns segundos e tente novamente.',
    });
    return;
  }

  recent.push(now);
  aiRateBuckets.set(key, recent);

  if (aiRateBuckets.size > 500) {
    for (const [bucketKey, timestamps] of aiRateBuckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) aiRateBuckets.delete(bucketKey);
      else aiRateBuckets.set(bucketKey, active);
    }
  }

  next();
};

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const smallJsonParser = express.json({ limit: '1mb' });
const mediaJsonParser = express.json({ limit: '12mb' });

const authRateBuckets = new Map<string, number[]>();
const AUTH_RATE_WINDOW_MS = 5 * 60_000;
const AUTH_RATE_MAX_ATTEMPTS = 15;

const getAuthRateKey = (req: Request): string => req.ip || 'unknown';

const pinAuthRateLimit = (req: Request, res: Response, next: NextFunction) => {
  const key = getAuthRateKey(req);
  const now = Date.now();
  const cutoff = now - AUTH_RATE_WINDOW_MS;
  const recent = (authRateBuckets.get(key) || []).filter((ts) => ts > cutoff);
  if (recent.length >= AUTH_RATE_MAX_ATTEMPTS) {
    res.status(429).json({
      error: 'Muitas tentativas incorretas de PIN. Aguarde alguns minutos e tente novamente.',
    });
    return;
  }
  authRateBuckets.set(key, recent);
  next();
};

const recordFailedPinAttempt = (req: Request) => {
  const key = getAuthRateKey(req);
  const now = Date.now();
  const cutoff = now - AUTH_RATE_WINDOW_MS;
  const recent = (authRateBuckets.get(key) || []).filter((ts) => ts > cutoff);
  recent.push(now);
  authRateBuckets.set(key, recent);
  if (authRateBuckets.size > 500) {
    for (const [bucketKey, timestamps] of authRateBuckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) authRateBuckets.delete(bucketKey);
      else authRateBuckets.set(bucketKey, active);
    }
  }
};

const clearPinAttempts = (req: Request) => {
  authRateBuckets.delete(getAuthRateKey(req));
};

app.get('/api/health', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    status: 'ok',
    service: 'el-nathan-inteligente',
    uptimeSec: Math.round(process.uptime()),
    aiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    pinConfigured: Boolean(getConfiguredEnvPin() || claimedPinRecord),
  });
});

app.get('/api/auth/status', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    pinConfigured: Boolean(getConfiguredEnvPin() || claimedPinRecord),
  });
});

app.post('/api/auth/claim-pin', smallJsonParser, pinAuthRateLimit, (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (getConfiguredEnvPin() || claimedPinRecord) {
    res.status(409).json({
      error: 'O PIN de acesso já está definido. Digite o PIN para entrar.',
    });
    return;
  }
  const { pin } = (req.body || {}) as { pin?: unknown };
  const cleanPin = typeof pin === 'string' ? pin.trim() : '';
  if (cleanPin.length < 4 || cleanPin.length > 32) {
    recordFailedPinAttempt(req);
    res.status(400).json({ error: 'Informe um PIN entre 4 e 32 caracteres.' });
    return;
  }

  claimedPinRecord = hashPinWithScrypt(cleanPin);
  savePersistedAuthState({
    claimedPinRecord,
    sessionSecret: fallbackSecret,
  });
  clearPinAttempts(req);
  const token = signSessionToken('elnathan_admin');
  res.json({ token, expiresIn: SESSION_TTL_SECONDS });
});

app.post('/api/auth/login-pin', smallJsonParser, pinAuthRateLimit, (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const { pin } = (req.body || {}) as { pin?: unknown };
  const cleanPin = typeof pin === 'string' ? pin.trim() : '';
  if (!cleanPin) {
    res.status(400).json({ error: 'Digite seu PIN para entrar.' });
    return;
  }

  const envPin = getConfiguredEnvPin();
  let valid = false;
  if (envPin) {
    valid = verifyPinAgainstEnv(cleanPin, envPin);
  } else if (claimedPinRecord) {
    valid = verifyPinWithScrypt(cleanPin, claimedPinRecord);
  } else {
    res.status(409).json({
      error: 'Nenhum PIN configurado ainda. Recarregue a página para definir seu PIN.',
    });
    return;
  }

  if (!valid) {
    recordFailedPinAttempt(req);
    res.status(401).json({ error: 'PIN incorreto. Verifique e tente novamente.' });
    return;
  }

  clearPinAttempts(req);
  const token = signSessionToken('elnathan_admin');
  res.json({ token, expiresIn: SESSION_TTL_SECONDS });
});

// Transcribe audio using Gemini 3.5 Transcribe
app.post(
  '/api/ai/transcribe',
  mediaJsonParser,
  requireAuth,
  aiRateLimit,
  async (req: AuthRequest, res: Response) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({ error: 'Chave da API Gemini não configurada no servidor.' });
        return;
      }

      const { audioBase64, mimeType } = req.body as { audioBase64?: string; mimeType?: string };
      if (!audioBase64 || typeof audioBase64 !== 'string' || !audioBase64.trim()) {
        res.status(400).json({ error: 'Áudio não enviado.' });
        return;
      }
      if (audioBase64.length > 10_000_000) {
        res.status(400).json({ error: 'Áudio muito longo. Grave comandos mais curtos.' });
        return;
      }

      const safeMime =
        typeof mimeType === 'string' && mimeType.startsWith('audio/')
          ? mimeType.split(';')[0].trim().slice(0, 60)
          : 'audio/webm';

      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: 'gemini-3.5-transcribe',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: safeMime,
                  data: audioBase64.trim(),
                },
              },
              {
                text: 'Transcreva fielmente este comando em português do Brasil sobre viagens de transporte, nomes de motoristas, veículos (VAN, HR, VUC, MÉDIO 3/4), quilometragem e pedágios. Retorne apenas a transcrição exata.',
              },
            ],
          },
        })
      );

      const transcript = (response.text ?? '').trim();
      res.json({ transcript });
    } catch (error) {
      console.error('Erro na transcrição de áudio:', error);
      res.status(500).json({
        error: 'Falha ao transcrever o áudio. Você pode digitar o comando ou tentar gravar novamente.',
      });
    }
  }
);

// Parse single or multiple trip commands with Gemini 4 Hydrogen
app.post(
  '/api/ai/parse-trips',
  smallJsonParser,
  requireAuth,
  aiRateLimit,
  async (req: AuthRequest, res: Response) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({ error: 'Chave da API Gemini não configurada no servidor.' });
        return;
      }

      const {
        command,
        drivers = [],
        clients = [],
        categories = ['VAN', 'HR', 'VUC', 'MÉDIO 3/4'],
        defaultTollRule = 'reembolsavel_cliente',
        todayDate,
      } = req.body as {
        command?: string;
        drivers?: DriverContextItem[];
        clients?: ClientContextItem[];
        categories?: string[];
        defaultTollRule?: string;
        todayDate?: string;
      };

      if (!command || typeof command !== 'string' || !command.trim()) {
        res.status(400).json({ error: 'Informe um comando de texto ou voz para interpretar.' });
        return;
      }
      if (command.trim().length > 4000) {
        res.status(400).json({ error: 'Comando muito longo. Limite de 4.000 caracteres por vez.' });
        return;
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

REGRAS CRÍTICAS (INVIOLÁVEIS):
1. NUNCA invente motoristas, placas ou valores financeiros de frete. Consulte EXCLUSIVAMENTE a lista real de motoristas e clientes fornecida no contexto.
2. Se o usuário mencionar um motorista que corresponde a um nome (ou primeiro nome / apelido claro) na lista de motoristas cadastrados, preencha driverMatchId com o id exato e driverMatchedName com o nome cadastrado. Se houver empate (ex: dois "João") ou não existir nenhum motorista compatível, deixe driverMatchId vazio (null) e marque needsDriverClarification = true explicando em ambiguityReason.
3. Identificação de veículo:
   - Se o usuário informou explicitamente a categoria (ex: VAN, HR, VUC, MÉDIO 3/4) ou placa, utilize essa categoria/placa (preferindo o veículo correspondente do cadastro do motorista).
   - Se o usuário NÃO informou o veículo e o motorista tem apenas 1 veículo cadastrado, preencha automaticamente vehicleCategory e vehiclePlate do cadastro do motorista.
   - Se o motorista tem MAIS DE 1 veículo cadastrado e o usuário NÃO especificou qual veículo/categoria/placa foi usado, marque needsVehicleClarification = true e explique em ambiguityReason ("Motorista possui mais de um veículo cadastrado; confirme qual foi utilizado.").
4. Quilometragem: extraia o número exato de km (ex: "275 quilômetros" -> 275). Se faltar km, deixe km = null e explique em ambiguityReason.
5. Pedágios: extraia cada pedágio mencionado separadamente no array tolls (ex: "dois pedágios, 18,50 e 12,90" -> dois itens: amount 18.5 e amount 12.9). Se a operadora (Sem Parar, ConectCar, Veloe, Outras), quem pagou (motorista, empresa, cliente) ou a situação de reembolso forem mencionadas, preencha; caso contrário use null para o sistema aplicar a regra padrão do cliente (${safeDefaultRule}).
6. Clientes: se o cliente for citado e existir na lista de clientes, preencha clientId e clientMatchedName.
7. Se o comando contiver múltiplas viagens em sequência (ex: "João 275 km e Maria 120 km"), retorne todas no array trips.
8. Data: se citada (ex: "ontem", "dia 02/12"), converta para YYYY-MM-DD com base na data de referência ${refDate}. Se não citada, use ${refDate}.`;

      const contextPayload = {
        dataReferencia: refDate,
        categoriasDisponiveis: safeCategories,
        regraPadraoPedagio: safeDefaultRule,
        motoristasCadastrados: safeDrivers,
        clientesCadastrados: safeClients,
        comandoUsuario: command.trim(),
      };

      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: JSON.stringify(contextPayload),
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                assistantMessage: {
                  type: Type.STRING,
                  description:
                    'Resumo curto e cordial em português explicando o que foi identificado e se há alguma dúvida.',
                },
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
        })
      );

      const parsed = safeParseGeminiJson<{
        assistantMessage?: string;
        trips?: Array<Record<string, unknown>>;
      }>(response.text ?? '{}');

      // Server-side integrity guard: never allow hallucinated IDs or invalid numeric/date outputs
      const sanitizedTrips = sanitizeAiParsedTrips({
        rawTrips: parsed.trips,
        safeDrivers,
        safeClients,
        safeDefaultRule,
        refDate,
      });

      res.json({
        assistantMessage:
          typeof parsed.assistantMessage === 'string' ? parsed.assistantMessage.trim().slice(0, 500) : '',
        trips: sanitizedTrips,
      });
    } catch (error) {
      console.error('Erro ao interpretar comando com IA:', error);
      res.status(500).json({
        error: 'Não foi possível processar o comando com a IA agora. Verifique a conexão ou tente novamente.',
      });
    }
  }
);

function sanitizeAiParsedTrips(params: {
  rawTrips: unknown;
  safeDrivers: DriverContextItem[];
  safeClients: ClientContextItem[];
  safeDefaultRule: string;
  refDate: string;
}) {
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

    const vehicles = Array.isArray(matchedDriver?.vehicles) ? matchedDriver!.vehicles : [];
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
        if (foundVehicle) {
          vehiclePlate = foundVehicle.plate;
        }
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
        const rawPaidBy = typeof item.paidBy === 'string' ? item.paidBy.trim().toLowerCase() : '';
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
        typeof t.clientMentionedName === 'string' ? t.clientMentionedName.trim().slice(0, 100) : null,
      km,
      tripDate,
      tolls: sanitizedTolls,
      notes: typeof t.notes === 'string' ? t.notes.trim().slice(0, 300) : '',
      ambiguityReason,
    };
  });
}

// Parse DHL/client romaneio or manifesto (image, PDF or CSV/text) into trip drafts with Gemini 4 Hydrogen
app.post(
  '/api/ai/parse-romaneio',
  mediaJsonParser,
  requireAuth,
  aiRateLimit,
  async (req: AuthRequest, res: Response) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({ error: 'Chave da API Gemini não configurada no servidor.' });
        return;
      }

      const {
        fileBase64,
        mimeType,
        rawText,
        drivers = [],
        clients = [],
        categories = ['VAN', 'HR', 'VUC', 'MÉDIO 3/4'],
        defaultTollRule = 'reembolsavel_cliente',
        todayDate,
      } = req.body as {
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
        res.status(400).json({ error: 'Envie uma foto, PDF ou texto/CSV do romaneio.' });
        return;
      }

      if (hasFile) {
        if (fileBase64!.length > 10_000_000) {
          res.status(400).json({ error: 'Arquivo muito grande. Limite máximo de 7 MB.' });
          return;
        }
        if (!mimeType || !allowedFileMimes.has(mimeType.toLowerCase())) {
          res.status(400).json({
            error: 'Formato não suportado. Envie JPG, PNG, WEBP, PDF ou CSV/texto.',
          });
          return;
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
          inlineData: {
            mimeType: mimeType!.toLowerCase(),
            data: fileBase64!.trim(),
          },
        });
      }

      const contextText = JSON.stringify({
        dataReferencia: refDate,
        categoriasDisponiveis: safeCategories,
        regraPadraoPedagio: safeDefaultRule,
        motoristasCadastrados: safeDrivers,
        clientesCadastrados: safeClients,
      });

      parts.push({
        text: `Você é o assistente operacional da El Nathan Transportes. Analise este romaneio, manifesto de carga ou planilha de rotas (como romaneios DHL) e extraia todas as viagens/rotas encontradas para conferência antes do lançamento.

REGRAS CRÍTICAS:
1. NUNCA invente motoristas, placas ou rotas que não estejam no documento.
2. Cruze nomes de motoristas ou placas encontrados no romaneio com a lista motoristasCadastrados para preencher driverMatchId, driverMatchedName, vehicleCategory e vehiclePlate. Se não encontrar correspondência exata, deixe driverMatchId = null e marque needsDriverClarification = true informando o nome/placa lido em driverMentionedName.
3. Identifique a quilometragem (km) quando constar no documento; se não constar, deixe km = null e explique em ambiguityReason ("Quilometragem não informada no romaneio; preencha antes de salvar.").
4. Identifique cliente (ex: DHL) cruzando com clientesCadastrados quando aplicável, data da rota no formato YYYY-MM-DD (usando ${refDate} se ausente), pedágios listados no romaneio e observações úteis (número de manifesto/DT/rota/destino em notes).

Contexto cadastrado:
${contextText}
${hasText ? `\nConteúdo do romaneio/arquivo:\n${rawText!.trim().slice(0, 80_000)}` : ''}`,
      });

      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: { parts },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                assistantMessage: {
                  type: Type.STRING,
                  description: 'Resumo curto em português do que foi extraído do romaneio.',
                },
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
        })
      );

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

      res.json({
        assistantMessage:
          typeof parsed.assistantMessage === 'string' && parsed.assistantMessage.trim()
            ? parsed.assistantMessage.trim().slice(0, 500)
            : `${sanitizedTrips.length} rota(s) extraída(s) do romaneio para conferência.`,
        trips: sanitizedTrips,
      });
    } catch (error) {
      console.error('Erro ao ler romaneio com IA:', error);
      res.status(500).json({
        error:
          'Não foi possível ler o romaneio agora. Tente uma imagem/PDF mais nítida ou arquivo CSV.',
      });
    }
  }
);

// Parse toll receipt image or CSV/text statement (PagBem, Sem Parar, Veloe, ConectCar) with Gemini 4 Hydrogen
app.post(
  '/api/ai/parse-toll-receipt',
  mediaJsonParser,
  requireAuth,
  aiRateLimit,
  async (req: AuthRequest, res: Response) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({ error: 'Chave da API Gemini não configurada no servidor.' });
        return;
      }

      const { imageBase64, mimeType, rawText, todayDate } = req.body as {
        imageBase64?: string;
        mimeType?: string;
        rawText?: string;
        todayDate?: string;
      };

      const allowedImageMimes = new Set(['image/jpeg', 'image/png', 'image/webp']);
      const hasImage = typeof imageBase64 === 'string' && imageBase64.trim().length > 0;
      const hasText = typeof rawText === 'string' && rawText.trim().length > 0;

      if (!hasImage && !hasText) {
        res.status(400).json({ error: 'Envie uma foto/imagem do comprovante ou o texto/CSV do extrato.' });
        return;
      }

      if (hasImage) {
        if (imageBase64!.length > 9_000_000) {
          res.status(400).json({ error: 'Imagem muito grande. Reduza para menos de 6 MB.' });
          return;
        }
        if (!mimeType || !allowedImageMimes.has(mimeType.toLowerCase())) {
          res.status(400).json({ error: 'Formato de imagem não suportado. Use JPG, PNG ou WEBP.' });
          return;
        }
      }

      const refDate =
        typeof todayDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(todayDate)
          ? todayDate
          : getBrazilIsoDate();

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (hasImage) {
        parts.push({
          inlineData: {
            mimeType: mimeType!.toLowerCase(),
            data: imageBase64!.trim(),
          },
        });
      }

      const clippedText = hasText ? rawText!.trim().slice(0, 80_000) : '';
      parts.push({
        text: `Extraia todos os lançamentos individuais de pedágio ou vale-pedágio presentes neste comprovante/extrato (Sem Parar, Veloe, ConectCar, PagBem ou cupom de cabine).
Data de referência caso alguma linha não tenha ano completo: ${refDate}.
Regras:
- Extraia o valor exato em reais (número positivo).
- Converta a data para YYYY-MM-DD (se ausente, use ${refDate}).
- Identifique rodovia, praça de pedágio, operadora da tag (Sem Parar, ConectCar, Veloe, Outras ou Nenhum), placa do veículo (sem espaços, ex: ABC1D23) e código/número do comprovante quando visível.
- Nunca invente lançamentos que não existam no documento.
${clippedText ? `\nConteúdo do extrato:\n${clippedText}` : ''}`,
      });

      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: { parts },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                summary: {
                  type: Type.STRING,
                  description: 'Resumo breve em português do que foi identificado no comprovante/extrato.',
                },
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
        })
      );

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
              const tagOperator = validOps.has(rawOp)
                ? rawOp
                : rawOp.toLowerCase().includes('sem parar')
                ? 'Sem Parar'
                : rawOp.toLowerCase().includes('conect')
                ? 'ConectCar'
                : rawOp.toLowerCase().includes('veloe')
                ? 'Veloe'
                : rawOp.toLowerCase().includes('pagbem')
                ? 'Outras'
                : 'Outras';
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

      res.json({
        summary:
          typeof parsed.summary === 'string'
            ? parsed.summary.trim().slice(0, 400)
            : `${items.length} lançamento(s) identificado(s).`,
        items,
      });
    } catch (error) {
      console.error('Erro ao ler comprovante/extrato com IA:', error);
      res.status(500).json({
        error: 'Não foi possível ler o comprovante ou extrato agora. Tente uma imagem mais nítida ou arquivo CSV.',
      });
    }
  }
);

// Natural-language Financial Copilot over aggregated workspace metrics (no PII sent)
app.post(
  '/api/ai/financial-copilot',
  smallJsonParser,
  requireAuth,
  aiRateLimit,
  async (req: AuthRequest, res: Response) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({ error: 'Chave da API Gemini não configurada no servidor.' });
        return;
      }

      const { question, summaryContext } = req.body as {
        question?: string;
        summaryContext?: Record<string, unknown>;
      };

      if (!question || typeof question !== 'string' || !question.trim()) {
        res.status(400).json({ error: 'Digite uma pergunta sobre a operação ou o financeiro.' });
        return;
      }

      const clippedQuestion = question.trim().slice(0, 600);
      const serializedContext = JSON.stringify(summaryContext || {}).slice(0, 40_000);

      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Pergunta do gestor da El Nathan Transportes:
"${clippedQuestion}"

Dados reais consolidados da operação (JSON):
${serializedContext}`,
          config: {
            systemInstruction:
              'Você é o analista financeiro sênior da El Nathan Transportes (operação de entregas com motoristas agregados, cliente principal DHL, pedágios e comissões de agenciadores). Responda em português do Brasil de forma direta, clara e objetiva usando APENAS os números fornecidos no JSON. Nunca invente valores, nomes ou datas que não estejam nos dados. Sempre formate valores monetários em R$ (padrão brasileiro) e destaque números-chave ou alertas práticos em até 6 linhas curtas.',
          },
        })
      );

      const answer = (response.text ?? '').trim();
      if (!answer) {
        res.status(502).json({ error: 'Não foi possível gerar resposta com os dados atuais.' });
        return;
      }

      res.json({ answer });
    } catch (error) {
      console.error('Erro no Consultor Financeiro IA:', error);
      res.status(500).json({
        error: 'Não foi possível consultar o analista financeiro agora. Tente novamente em instantes.',
      });
    }
  }
);

// Reconcile DHL / client statement (image, PDF, or CSV/text) against existing trips
app.post(
  '/api/ai/reconcile-dhl',
  mediaJsonParser,
  requireAuth,
  aiRateLimit,
  async (req: AuthRequest, res: Response) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({ error: 'Chave da API Gemini não configurada no servidor.' });
        return;
      }

      const {
        fileBase64,
        mimeType,
        rawText,
        existingTrips = [],
        drivers = [],
        todayDate,
      } = req.body as {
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
        res.status(400).json({
          error: 'Envie uma foto, PDF ou CSV/texto do extrato ou fechamento da DHL/cliente.',
        });
        return;
      }

      if (hasFile) {
        if (fileBase64!.length > 10_000_000) {
          res.status(400).json({ error: 'Arquivo muito grande. Limite máximo de 7 MB.' });
          return;
        }
        if (!mimeType || !allowedFileMimes.has(mimeType.toLowerCase())) {
          res.status(400).json({
            error: 'Formato não suportado. Envie JPG, PNG, WEBP, PDF ou CSV/TXT.',
          });
          return;
        }
      }

      const refDate =
        typeof todayDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(todayDate)
          ? todayDate
          : getBrazilIsoDate();

      const safeTrips = Array.isArray(existingTrips) ? existingTrips.slice(0, 300) : [];
      const safeDrivers = Array.isArray(drivers) ? drivers.slice(0, 150) : [];

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (hasFile) {
        parts.push({
          inlineData: {
            mimeType: mimeType!.toLowerCase(),
            data: fileBase64!.trim(),
          },
        });
      }

      parts.push({
        text: `Você é o auditor financeiro da El Nathan Transportes. Analise este demonstrativo/extrato de fechamento do cliente (ex: DHL) e faça a conciliação rota a rota com as viagens já lançadas no sistema.

REGRAS CRÍTICAS:
1. Extraia todas as rotas/viagens listadas no documento com data (YYYY-MM-DD, padrão ${refDate}), motorista ou placa mencionada, categoria se constar, quilometragem (km) se constar, valor cobrado/pago pelo cliente (billedAmount) e pedágio reembolsado se constar.
2. Compare cada rota extraída com existingTrips (comparando data próxima/exata, motorista/placa e km/valor).
3. Classifique cada item em status:
   - "conferido": rota encontrada em existingTrips e valor compatível (diferença <= R$ 2,00).
   - "divergente": rota encontrada em existingTrips, porém o valor no extrato difere do lançado (informe matchedTripId, matchedTripNumber, systemAmount e differenceNote).
   - "nao_lancada": rota presente no extrato do cliente que NÃO aparece em existingTrips (provável rota esquecida de lançar).
4. Cruze driverMatchId usando motoristasCadastrados quando possível. Nunca invente itens fora do documento.

Motoristas cadastrados:
${JSON.stringify(safeDrivers)}

Viagens já lançadas no sistema:
${JSON.stringify(safeTrips)}
${hasText ? `\nConteúdo do extrato/fechamento:\n${rawText!.trim().slice(0, 80_000)}` : ''}`,
      });

      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: { parts },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                summary: {
                  type: Type.STRING,
                  description: 'Resumo curto da conciliação em português.',
                },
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
        })
      );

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
              const rawStatus = typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';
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

      res.json({
        summary:
          typeof parsed.summary === 'string' && parsed.summary.trim()
            ? parsed.summary.trim().slice(0, 500)
            : `${items.length} rota(s) analisada(s) na conciliação.`,
        items,
      });
    } catch (error) {
      console.error('Erro na conciliação DHL com IA:', error);
      res.status(500).json({
        error: 'Não foi possível conciliar o extrato agora. Tente uma imagem/PDF mais nítida ou CSV.',
      });
    }
  }
);

app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err && typeof err === 'object' && 'type' in err) {
    const errType = (err as { type?: string }).type;
    if (errType === 'entity.too.large') {
      res.status(413).json({ error: 'Arquivo ou comando enviado excede o tamanho máximo permitido.' });
      return;
    }
    if (errType === 'entity.parse.failed') {
      res.status(400).json({ error: 'Formato JSON inválido na solicitação.' });
      return;
    }
  }
  next(err);
});

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;

  if (process.env.NODE_ENV !== 'production') {
    process.env.DISABLE_HMR = 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });

    // When HMR is disabled in Cloud Run / AI Studio, prevent Vite's default
    // /@vite/client from opening a doomed wss://...:24678 WebSocket while keeping
    // CSS injection (updateStyle/removeStyle) and import.meta.hot stubs working.
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.type('application/javascript').send(`
import "/node_modules/vite/dist/client/env.mjs";
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    dispose() {},
    prune() {},
    invalidate() {},
    decline() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) {
  return url;
}
export class ErrorOverlay {}
`);
    });

    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      const indexHtml = path.join(distPath, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build not found');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`EL NATHAN INTELIGENTE rodando na porta ${PORT}`);
  });
}

startServer();
