import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import {
  normalizeNetlifyDeployPayload,
  parseNetlifyBadgeSvg,
  verifyNetlifyWebhookAuth,
} from '../src/lib/netlifyServer';

test('parseNetlifyBadgeSvg detects success, building, failed, and canceled states', () => {
  assert.equal(parseNetlifyBadgeSvg('<svg><text>Success</text></svg>').status, 'success');
  assert.equal(parseNetlifyBadgeSvg('<svg><text>Building</text></svg>').status, 'building');
  assert.equal(parseNetlifyBadgeSvg('<svg><text>Failed</text></svg>').status, 'failed');
  assert.equal(parseNetlifyBadgeSvg('<svg><text>Canceled</text></svg>').status, 'canceled');
  assert.equal(parseNetlifyBadgeSvg('not-svg').status, 'unknown');
});

test('normalizeNetlifyDeployPayload normalizes Netlify webhook and API deploy fields safely', () => {
  const rec = normalizeNetlifyDeployPayload(
    {
      id: 'dep_12345',
      state: 'READY',
      branch: 'main',
      commit_ref: 'abcdef1234567890',
      commit_message: 'feat: atualizar painel',
      context: 'production',
      deploy_time: 41.7,
      deploy_ssl_url: 'https://sisteminhaw.netlify.app',
      summary: {
        messages: [
          { type: 'info', title: 'Build completed', description: 'Vite build finished in 3s' },
        ],
      },
    },
    'netlify_api'
  );

  assert.equal(rec.id, 'dep_12345');
  assert.equal(rec.state, 'ready');
  assert.equal(rec.branch, 'main');
  assert.equal(rec.commitRef, 'abcdef1234567890');
  assert.equal(rec.title, 'feat: atualizar painel');
  assert.equal(rec.deployTimeSec, 42);
  assert.equal(rec.summaryMessages?.length, 1);
  assert.equal(rec.summaryMessages?.[0].title, 'Build completed');
});

test('verifyNetlifyWebhookAuth validates header secret, query token, and JWS signature', () => {
  assert.equal(verifyNetlifyWebhookAuth({ secret: '' }), true);

  assert.equal(
    verifyNetlifyWebhookAuth({ secret: 'segredo123', headerSecret: 'segredo123' }),
    true
  );
  assert.equal(
    verifyNetlifyWebhookAuth({ secret: 'segredo123', queryToken: 'segredo123' }),
    true
  );
  assert.equal(
    verifyNetlifyWebhookAuth({ secret: 'segredo123', headerSecret: 'errado' }),
    false
  );

  const rawBody = JSON.stringify({ id: 'dep_1', state: 'ready' });
  const bodyHash = crypto.createHash('sha256').update(rawBody).digest('hex');
  const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sha256: bodyHash })).toString('base64url');
  const sig = crypto
    .createHmac('sha256', 'segredo123')
    .update(`${head}.${payload}`)
    .digest('base64url');
  const jwsHeader = `${head}.${payload}.${sig}`;

  assert.equal(
    verifyNetlifyWebhookAuth({ secret: 'segredo123', jwsHeader, rawBody }),
    true
  );
  assert.equal(
    verifyNetlifyWebhookAuth({ secret: 'segredo123', jwsHeader, rawBody: '{"tampered":true}' }),
    false
  );
});
