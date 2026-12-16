import type { FastifyInstance } from 'fastify';
import { afterEach, expect } from 'vitest';
import { operations } from '../../openapi/operations.js';
import { document } from '../../openapi/document.js';

const failures: string[] = [];
const routes = new Map(operations.map((o) => [o.method + ' ' + o.path, o]));
export function checkApiResponses(app: FastifyInstance) {
  app.addHook('onSend', async (req, reply, payload) => {
    const path = req.routeOptions.url?.replace(/:(\w+)/g, '{$1}');
    if (!path || typeof payload !== 'string') return;
    const method = req.method.toLowerCase();
    const operation = routes.get(method + ' ' + path);
    if (!operation) return; // Tests also register synthetic routes.
    const status = reply.statusCode;
    const label = method + ' ' + path + ' ' + status;
    if (!document.paths[path]?.[method]?.responses[status])
      failures.push(label + ' undocumented status');
    if (status >= 200 && status < 300) {
      const result = operation.response.safeParse(JSON.parse(payload));
      if (!result.success)
        failures.push(
          label + ' ' + result.error.issues.map((i) => i.path.join('.') + ' ' + i.code).join(', '),
        );
    }
  });
}
afterEach(() => {
  expect(failures.splice(0)).toEqual([]);
});
