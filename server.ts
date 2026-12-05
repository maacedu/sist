import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { GoogleGenAI, Type } from '@google/genai';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Initialize Firebase Admin only with projectId for verifyIdToken (needs no IAM)
const adminApp = getApps().length
  ? getApp()
  : initializeApp({
      projectId: firebaseConfig.projectId,
    });
const adminAuth = getAuth(adminApp);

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
  user?: DecodedIdToken;
}

const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Não autorizado: token ausente.' });
    return;
  }

  const token = authHeader.split('Bearer ')[1];
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email_verified) {
      res.status(403).json({ error: 'E-mail não verificado.' });
      return;
    }
    req.user = decoded;
    next();
  } catch (err) {
    console.error('Erro ao verificar token Firebase:', err);
    res.status(401).json({ error: 'Não autorizado: token inválido ou expirado.' });
  }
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

const app = express();
app.use(express.json({ limit: '12mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', service: 'el-nathan-inteligente' });
});

// Transcribe audio using Gemini 3.5 Transcribe
app.post('/api/ai/transcribe', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({ error: 'Chave da API Gemini não configurada no servidor.' });
      return;
    }

    const { audioBase64, mimeType } = req.body as { audioBase64?: string; mimeType?: string };
    if (!audioBase64 || typeof audioBase64 !== 'string') {
      res.status(400).json({ error: 'Áudio não enviado.' });
      return;
    }

    const safeMime = typeof mimeType === 'string' && mimeType.startsWith('audio/')
      ? mimeType.split(';')[0]
      : 'audio/webm';

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-transcribe',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: safeMime,
              data: audioBase64,
            },
          },
          {
            text: 'Transcreva fielmente este comando em português do Brasil sobre viagens de transporte, nomes de motoristas, veículos (VAN, HR, VUC, MÉDIO 3/4), quilometragem e pedágios. Retorne apenas a transcrição exata.',
          },
        ],
      },
    });

    const transcript = (response.text ?? '').trim();
    res.json({ transcript });
  } catch (error) {
    console.error('Erro na transcrição de áudio:', error);
    res.status(500).json({
      error: 'Falha ao transcrever o áudio. Você pode digitar o comando ou tentar gravar novamente.',
    });
  }
});

// Parse single or multiple trip commands with Gemini 4 Hydrogen
app.post('/api/ai/parse-trips', requireAuth, async (req: AuthRequest, res: Response) => {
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

    const safeDrivers = Array.isArray(drivers) ? drivers.slice(0, 200) : [];
    const safeClients = Array.isArray(clients) ? clients.slice(0, 200) : [];
    const safeCategories = Array.isArray(categories) ? categories.slice(0, 30) : ['VAN', 'HR', 'VUC', 'MÉDIO 3/4'];
    const refDate = typeof todayDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(todayDate)
      ? todayDate
      : new Date().toISOString().slice(0, 10);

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
5. Pedágios: extraia cada pedágio mencionado separadamente no array tolls (ex: "dois pedágios, 18,50 e 12,90" -> dois itens: amount 18.5 e amount 12.9). Se a operadora (Sem Parar, ConectCar, Veloe, Outras), quem pagou (motorista, empresa, cliente) ou a situação de reembolso forem mencionadas, preencha; caso contrário use null para o sistema aplicar a regra padrão do cliente (${defaultTollRule}).
6. Clientes: se o cliente for citado e existir na lista de clientes, preencha clientId e clientMatchedName.
7. Se o comando contiver múltiplas viagens em sequência (ex: "João 275 km e Maria 120 km"), retorne todas no array trips.
8. Data: se citada (ex: "ontem", "dia 02/12"), converta para YYYY-MM-DD com base na data de referência ${refDate}. Se não citada, use ${refDate}.`;

    const contextPayload = {
      dataReferencia: refDate,
      categoriasDisponiveis: safeCategories,
      regraPadraoPedagio: defaultTollRule,
      motoristasCadastrados: safeDrivers,
      clientesCadastrados: safeClients,
      comandoUsuario: command.trim(),
    };

    const response = await ai.models.generateContent({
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
              description: 'Resumo curto e cordial em português explicando o que foi identificado e se há alguma dúvida.',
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
    });

    const parsedText = (response.text ?? '{}').trim();
    const parsed = JSON.parse(parsedText);

    // Server-side integrity guard: never allow hallucinated driverMatchId or clientId
    const driverIds = new Set(safeDrivers.map((d) => d.id));
    const clientIds = new Set(safeClients.map((c) => c.id));

    if (Array.isArray(parsed.trips)) {
      parsed.trips = parsed.trips.map((t: Record<string, unknown>) => {
        const matchedDriver = typeof t.driverMatchId === 'string' && driverIds.has(t.driverMatchId)
          ? safeDrivers.find((d) => d.id === t.driverMatchId)
          : undefined;
        const matchedClient = typeof t.clientId === 'string' && clientIds.has(t.clientId)
          ? safeClients.find((c) => c.id === t.clientId)
          : undefined;

        let needsVehicleClarification = Boolean(t.needsVehicleClarification);
        let vehicleCategory = typeof t.vehicleCategory === 'string' ? t.vehicleCategory : null;
        let vehiclePlate = typeof t.vehiclePlate === 'string' ? t.vehiclePlate : null;
        let ambiguityReason = typeof t.ambiguityReason === 'string' ? t.ambiguityReason : null;

        if (matchedDriver) {
          if (matchedDriver.vehicles.length > 1 && !vehicleCategory && !vehiclePlate) {
            needsVehicleClarification = true;
            ambiguityReason = ambiguityReason || `${matchedDriver.name} possui ${matchedDriver.vehicles.length} veículos cadastrados. Selecione qual foi utilizado.`;
          } else if (matchedDriver.vehicles.length === 1) {
            vehicleCategory = vehicleCategory || matchedDriver.vehicles[0].category || matchedDriver.defaultVehicleCategory;
            vehiclePlate = vehiclePlate || matchedDriver.vehicles[0].plate || matchedDriver.defaultPlate;
          } else if (vehicleCategory && !vehiclePlate) {
            const foundVehicle = matchedDriver.vehicles.find(
              (v) => v.category.toUpperCase() === vehicleCategory?.toUpperCase()
            );
            if (foundVehicle) {
              vehiclePlate = foundVehicle.plate;
            }
          }
        }

        return {
          ...t,
          driverMatchId: matchedDriver ? matchedDriver.id : null,
          driverMatchedName: matchedDriver ? matchedDriver.name : null,
          needsDriverClarification: !matchedDriver || Boolean(t.needsDriverClarification),
          vehicleCategory,
          vehiclePlate,
          needsVehicleClarification,
          clientId: matchedClient ? matchedClient.id : null,
          clientMatchedName: matchedClient ? matchedClient.name : null,
          ambiguityReason,
        };
      });
    }

    res.json(parsed);
  } catch (error) {
    console.error('Erro ao interpretar comando com IA:', error);
    res.status(500).json({
      error: 'Não foi possível processar o comando com a IA agora. Verifique a conexão ou tente novamente.',
    });
  }
});

// Parse toll receipt image or CSV/text statement (PagBem, Sem Parar, Veloe, ConectCar) with Gemini 4 Hydrogen
app.post('/api/ai/parse-toll-receipt', requireAuth, async (req: AuthRequest, res: Response) => {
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
        : new Date().toISOString().slice(0, 10);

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

    const response = await ai.models.generateContent({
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
    });

    const parsed = JSON.parse((response.text ?? '{}').trim()) as {
      summary?: string;
      items?: Array<Record<string, unknown>>;
    };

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
              amount: Number(amount.toFixed(2)),
              tollDate,
              highway: typeof item.highway === 'string' ? item.highway.trim().slice(0, 100) : '',
              plaza: typeof item.plaza === 'string' ? item.plaza.trim().slice(0, 100) : '',
              tagOperator,
              vehiclePlate: plate,
              receiptRef: typeof item.receiptRef === 'string' ? item.receiptRef.trim().slice(0, 120) : '',
            };
          })
          .filter(Boolean)
      : [];

    res.json({
      summary: typeof parsed.summary === 'string' ? parsed.summary : `${items.length} lançamento(s) identificado(s).`,
      items,
    });
  } catch (error) {
    console.error('Erro ao ler comprovante/extrato com IA:', error);
    res.status(500).json({
      error: 'Não foi possível ler o comprovante ou extrato agora. Tente uma imagem mais nítida ou arquivo CSV.',
    });
  }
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
