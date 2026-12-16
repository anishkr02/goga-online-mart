import { it, expect } from 'vitest';
import { Pool } from 'pg';
import { Ajv2020 } from 'ajv/dist/2020.js';
import formats from 'ajv-formats';
import { buildApp } from '../src/app.js';
import { registerDocumentation } from '../openapi/ui.js';
import { document } from '../openapi/document.js';
import { operations } from '../openapi/operations.js';

it('matches every real Fastify method and route, including the signed webhook', async () => {
  const actual: string[] = [];
  const pool = new Pool();
  const app = await buildApp({
    pool,
    authTokenPepper: 'test',
    otpPepper: 'test',
    corsOrigin: 'http://localhost',
    logLevel: 'silent',
    registerDocumentation(instance) {
      instance.addHook('onRoute', (route) => {
        for (const method of [route.method].flat())
          if (!['HEAD', 'OPTIONS'].includes(method))
            actual.push(method.toLowerCase() + ' ' + route.url.replace(/:(\w+)/g, '{$1}'));
      });
    },
  });
  try {
    await app.ready();
    expect(actual.sort()).toEqual(operations.map((o) => o.method + ' ' + o.path).sort());
    const ids = Object.values(document.paths).flatMap((item) =>
      Object.values(item).map((o) => o.operationId),
    );
    expect(new Set(ids).size).toBe(actual.length);
    expect(app.hasRoute({ method: 'GET', url: '/docs' })).toBe(false);
  } finally {
    await app.close();
    await pool.end();
  }
});
it('serves bundled Swagger and the machine-readable contract on loopback only', async () => {
  const pool = new Pool();
  const app = await buildApp({
    pool,
    authTokenPepper: 'test',
    otpPepper: 'test',
    corsOrigin: 'http://localhost',
    logLevel: 'silent',
    registerDocumentation,
  });
  try {
    for (const url of [
      '/docs',
      '/docs/init.js',
      '/docs/swagger-ui.css',
      '/docs/swagger-ui-bundle.js',
      '/docs/openapi.json',
    ]) {
      const res = await app.inject(url);
      expect(res.statusCode, url).toBe(200);
      if (url.endsWith('.json')) expect(res.json()).toEqual(document);
    }
    expect((await app.inject({ url: '/docs', remoteAddress: '192.0.2.1' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/docs', headers: { host: 'example.org' } })).statusCode).toBe(
      404,
    );
  } finally {
    await app.close();
    await pool.end();
  }
});
it('validates request, parameter and response examples against the emitted schemas', () => {
  const ajv = new Ajv2020({ strict: false });
  formats.default(ajv);
  const spec = JSON.parse(JSON.stringify(document));
  const check = (media: { schema: object; example: unknown }, name: string) => {
    const valid = ajv.compile({ ...media.schema, components: spec.components });
    expect.soft(valid(media.example), name + ' ' + ajv.errorsText(valid.errors)).toBe(true);
  };
  for (const o of operations) {
    const name = o.method + ' ' + o.path;
    const entry = spec.paths[o.path][o.method];
    for (const p of entry.parameters) check(p, name + ' ' + p.name);
    if (entry.requestBody) {
      const body = entry.requestBody.content['application/json'];
      check(body, name + ' request');
      expect.soft(o.body!.safeParse(body.example).success, name).toBe(true);
    }
    for (const code of Object.keys(entry.responses)) {
      const response = entry.responses[code];
      if (response.content) check(response.content['application/json'], name + ' ' + code);
      else expect(spec.components.responses['Error' + code]).toBeTruthy();
    }
  }
  for (const err of Object.values<any>(spec.components.responses))
    check(err.content['application/json'], 'error');
});
it('distinguishes admin, device, gateway and guest credentials', () => {
  const paths = JSON.parse(JSON.stringify(document.paths));
  expect(paths['/admin/auth/enroll'].post.security).toEqual([{ DeviceBearer: [] }]);
  expect(paths['/admin/dashboard'].get.security).toEqual([{ AdminBearer: [] }]);
  expect(paths['/catalogue/shops'].get.security).toEqual([]);
  expect(paths['/webhooks/payments'].post.security).toEqual([{ GatewaySignature: [] }]);
  expect(paths['/orders'].post.parameters[0]).toMatchObject({
    name: 'Idempotency-Key',
    required: true,
  });
  expect(paths['/orders'].post.responses).toHaveProperty('201');
  expect(paths['/orders'].post.responses).toHaveProperty('200');
});
