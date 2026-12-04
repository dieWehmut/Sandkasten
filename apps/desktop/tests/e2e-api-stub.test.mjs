import assert from 'node:assert/strict';
import test from 'node:test';
import { E2E_API_RUNTIMES, startE2eApiStub } from '../scripts/e2e-api-stub.mjs';

test('serves the desktop runtime catalogue with CORS for the file renderer', async () => {
  const stub = await startE2eApiStub();
  try {
    const response = await fetch(`${stub.url}/v1/runtimes`, { headers: { Origin: 'null' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(await response.json(), { runtimes: E2E_API_RUNTIMES });
    assert.deepEqual(stub.requests, [{ method: 'GET', url: '/v1/runtimes' }]);
  } finally {
    await stub.close();
  }
});

test('answers unexpected API paths explicitly instead of hanging', async () => {
  const stub = await startE2eApiStub();
  try {
    const response = await fetch(`${stub.url}/v1/missing`);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'not found' });
  } finally {
    await stub.close();
  }
});
