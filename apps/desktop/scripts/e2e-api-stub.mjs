import { createServer } from 'node:http';

export const E2E_API_RUNTIMES = Object.freeze([
  Object.freeze({
    language: 'python',
    version: '3.13',
    image: 'python:3.13',
    status: 'ready',
    compile_phase: Object.freeze({ enabled: false }),
    run_phase: Object.freeze({ enabled: true }),
  }),
]);

function writeJson(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

export async function startE2eApiStub() {
  const requests = [];
  const server = createServer((request, response) => {
    const url = request.url ?? '/';
    requests.push({ method: request.method ?? '', url });
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    response.setHeader('Cache-Control', 'no-store');

    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }

    const pathname = new URL(url, 'http://127.0.0.1').pathname;
    if (request.method === 'GET' && pathname === '/v1/runtimes') {
      writeJson(response, 200, { runtimes: E2E_API_RUNTIMES });
      return;
    }

    writeJson(response, 404, { error: 'not found' });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    await new Promise((resolve) => server.close(resolve));
    throw new Error('the E2E API stub did not expose a TCP port');
  }

  let closed = false;
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    async close() {
      if (closed) return;
      closed = true;
      await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    },
  };
}
