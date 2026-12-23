import { createServer } from 'node:http';
import { once } from 'node:events';
import { beginSignIn } from './chatgpt.mjs';

const server = createServer();
server.listen(1455, '127.0.0.1');
await once(server, 'listening');
const callback = 'http://127.0.0.1:1455/auth/callback';
const signIn = await beginSignIn(process.env.BOT_DATA_DIR ?? 'data', callback);
const timeout = setTimeout(() => server.close(), 10 * 60_000);
server.on('request', async (request, response) => {
  const url = new URL(request.url, callback);
  if (url.pathname !== '/auth/callback' || request.method !== 'GET') {
    response.writeHead(404).end();
    return;
  }
  try {
    await signIn.complete(url);
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      .end('ChatGPT подключён. Можно закрыть вкладку.');
    console.log('ChatGPT plan access verified.');
  } catch (error) {
    response.writeHead(400).end('Authorization failed. Return to the app and try again.');
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    clearTimeout(timeout);
    server.close();
  }
});
console.log(signIn.url.href);
