# EL NATHAN INTELIGENTE

Sistema de gestão operacional e financeira para **El Nathan Transportes**: controle de motoristas agregados, frota, tabelas oficiais de frete (1–500 km), pedágios, faturamento de clientes, comissões de agenciadores, auditoria de rotas e conferência inteligente com Gemini AI.

## Principais Recursos

- **Lançamento Manual Prioritário**: registro ágil de viagens com cálculo automático de frete cliente, repasse ao motorista, pedágios (4 regras), despesas e lucro líquido.
- **Importação de Romaneio & Pedágios (IA)**: extração de rotas e comprovantes via PDF, imagem ou CSV/texto.
- **Consultor Financeiro (IA)**: respostas objetivas baseadas nos indicadores consolidados da operação.
- **Conferência DHL & Auditoria Automática**: detecção de possíveis duplicidades, lucro negativo/zerado, pedágios elevados e comparação com extratos do cliente.
- **Fechamentos & Relatórios**: acerto individual e em lote com alertas pré-fechamento, recibos em PDF, mensagens de WhatsApp e exportação Excel/JSON.

## Tecnologias

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS, PWA (`vite-plugin-pwa`)
- **Backend**: Node.js + Express (`server.ts`) com suporte opcional a Netlify Functions (`netlify/functions/api.ts`)
- **Banco e Autenticação**: Firebase Authentication + Cloud Firestore (`firestore.rules`)
- **IA (somente server-side)**: `@google/genai`

## Variáveis de Ambiente

Copie `.env.example` para `.env` em ambiente local ou configure no painel do provedor de hospedagem:

- `GEMINI_API_KEY`: chave da API Gemini usada exclusivamente no servidor (`/api/ai/*`)
- `APP_URL`: URL pública da aplicação
- `APP_ACCESS_PIN` *(opcional)*: PIN de acesso via servidor
- `SESSION_SECRET` *(recomendado em produção)*: chave secreta para assinatura de sessão
- `PORT` *(opcional, padrão `3000`)*: porta HTTP do servidor Node.js

## Comandos

```bash
npm install        # Instala dependências
npm run dev        # Inicia servidor de desenvolvimento (Express + Vite)
npm run build      # Gera build de produção em dist/
npm start          # Inicia servidor de produção (node server.ts)
npm run lint       # Valida tipagem TypeScript (tsc --noEmit)
npm test           # Executa testes unitários financeiros e de auditoria
```

## Deploy na Netlify (via GitHub)

1. Conecte o repositório na Netlify com os comandos padrão do `netlify.toml` (`npm run build`, diretório `dist`, funções em `netlify/functions`).
2. Em **Site configuration → Environment variables**, cadastre:
   - `GEMINI_API_KEY` (obrigatória para leitura de romaneio, pedágios, consultor e conferência DHL)
   - `APP_ACCESS_PIN` (obrigatória para autenticar a sessão no servidor e liberar as rotas `/api/ai/*`)
   - `SESSION_SECRET` *(opcional)*
3. No **Firebase Console → Authentication → Settings → Authorized domains**, adicione o domínio `.netlify.app` do seu site para habilitar a sincronização com Google.

