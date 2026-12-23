import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const planScope = 'chatgpt.tokens.use.direct';
const requiredScopes = [planScope, 'resource.invoke', 'offline_access'];

async function checked(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(90000) });
  if (!response.ok) throw Error(`ChatGPT returned HTTP ${response.status}`);
  return response;
}

async function exchange(params) {
  return (await checked(issuer + '/api/accounts/oauth/token', {
    method: 'POST', body: new URLSearchParams({ ...params, resource }),
  })).json();
}

async function validateIdentity(token, clientId, nonce) {
  const parts = token.split('.');
  if (parts.length !== 3) throw Error('Invalid ID token');
  const [header, claims] = parts.slice(0, 2).map(p => JSON.parse(Buffer.from(p, 'base64url')));
  const metadata = await (await checked(issuer + '/.well-known/openid-configuration')).json();
  if (new URL(metadata.jwks_uri).origin !== issuer) throw Error('Unexpected public-key location');
  const { keys } = await (await checked(metadata.jwks_uri)).json();
  const key = keys.find(k => k.kid === header.kid && k.kty === 'RSA');
  if (header.alg !== 'RS256' || !key || !verify('RSA-SHA256', Buffer.from(parts.slice(0, 2).join('.')),
    createPublicKey({ key, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))) throw Error('Invalid ID token signature');
  const audience = [claims.aud].flat();
  if (claims.iss !== issuer || !audience.includes(clientId) ||
      ((audience.length > 1 || claims.azp) && claims.azp !== clientId) ||
      !Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now() ||
      claims.nonce !== nonce || typeof claims.sub !== 'string') throw Error('Invalid ID token claims');
  return claims.sub;
}

function credentials(tokens, previous = {}) {
  const scope = tokens.scope ?? previous.scope ?? '';
  if (!requiredScopes.every(s => scope.split(/\s+/).includes(s)) ||
      !tokens.access_token || !tokens.refresh_token || !(tokens.expires_in > 0)) {
    throw Error('ChatGPT plan permission or session missing');
  }
  return {
    ...previous, scope, accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
    expiresAt: Date.now() + tokens.expires_in * 1000,
  };
}

async function saveSession(file, session) {
  const temp = file + '.' + randomUUID();
  await writeFile(temp, JSON.stringify(session), { mode: 0o600, flag: 'wx' });
  await rename(temp, file);
}

export async function beginSignIn(directory, redirect) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = resolve(directory, 'chatgpt-session.json');
  const hostFile = resolve(directory, 'chatgpt-host');
  let hostId;
  try { hostId = (await readFile(hostFile, 'utf8')).trim(); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    hostId = 'urn:uuid:' + randomUUID();
    await writeFile(hostFile, hostId, { flag: 'wx', mode: 0o600 });
  }
  let previous;
  try { previous = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const random = () => randomBytes(32).toString('base64url');
  const state = random(), nonce = random(), verifier = random();
  const url = new URL(issuer + '/api/accounts/authorize');
  url.search = new URLSearchParams({
    client_id: previous?.clientId ?? 'dynamic_agent_client',
    ...(previous ? {} : { agent_name_hint: 'FatSecret Diary Telegram Bot' }),
    ext_agent_host_id: hostId, response_type: 'code', redirect_uri: redirect,
    scope: ['openid', 'profile', 'email', ...requiredScopes].join(' '), resource, state, nonce,
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  return { url, async complete(callback) {
    const params = callback.searchParams;
    if (params.get('state') !== state) throw Error('OAuth state mismatch');
    const issued = params.get('client_id');
    const clientId = previous?.clientId ?? issued;
    if (params.has('error') || !params.get('code') || !/^oaiapp_[A-Za-z0-9_-]+$/.test(clientId ?? '') ||
        (issued && issued !== clientId)) throw Error('ChatGPT authorization did not complete');
    const tokens = await exchange({
      grant_type: 'authorization_code', client_id: clientId, code: params.get('code'),
      code_verifier: verifier, redirect_uri: redirect,
    });
    const identity = await validateIdentity(tokens.id_token, clientId, nonce);
    if (previous && previous.identity !== identity) throw Error('Selected a different ChatGPT account');
    await saveSession(file, credentials(tokens, { clientId, identity }));
  } };
}

export async function planResponse(directory, payload) {
  const file = resolve(directory, 'chatgpt-session.json');
  let session = JSON.parse(await readFile(file, 'utf8'));
  if (session.expiresAt < Date.now() + 60000) {
    const tokens = await exchange({
      grant_type: 'refresh_token', client_id: session.clientId, refresh_token: session.refreshToken,
    });
    session = credentials(tokens, session);
    await saveSession(file, session);
  }
  const headers = { authorization: `Bearer ${session.accessToken}` };
  const { max_output_tokens: _limit, ...body } = payload;
  if (!body.model) {
    const catalog = await (await checked(resource + '/models', { headers })).json();
    body.model = catalog.models?.find(m => m.visibility === 'list' && /^gpt-\d+\.\d+-sol$/.test(m.slug))?.slug;
    if (!body.model) throw Error('No compatible ChatGPT model is available');
  }
  const response = await checked(resource + '/responses', {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, store: false, stream: true }),
  });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop();
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (!data || data === '[DONE]') continue;
        const event = JSON.parse(data);
        if (event.type === 'response.completed') return event.response;
        if (['response.failed', 'response.incomplete', 'error'].includes(event.type)) throw Error('ChatGPT response failed');
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
  throw Error('ChatGPT did not complete the response');
}
