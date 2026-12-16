import type { FastifyInstance } from 'fastify';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { document } from './document.js';

const require = createRequire(import.meta.url);
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NijoMart API</title><link rel="stylesheet" href="/docs/swagger-ui.css"></head>
<body style="margin:0"><div id="swagger-ui"></div>
<script src="/docs/swagger-ui-bundle.js"></script><script src="/docs/init.js"></script></body></html>`;

export function registerDocumentation(app: FastifyInstance) {
  const serve = (url: string, type: string, body: string | Buffer) =>
    app.get(url, async (req, reply) => {
      if (
        !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.raw.socket.remoteAddress ?? '') ||
        !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '')
      )
        return reply.code(404).send({ error: 'Not found' });
      return reply
        .header('Cache-Control', 'no-store')
        .header(
          'Content-Security-Policy',
          "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
        )
        .type(type)
        .send(body);
    });
  serve('/docs', 'text/html; charset=utf-8', html);
  serve('/docs/openapi.json', 'application/json', JSON.stringify(document));
  serve(
    '/docs/init.js',
    'application/javascript',
    `SwaggerUIBundle({url:'/docs/openapi.json',dom_id:'#swagger-ui',validatorUrl:null,persistAuthorization:false,docExpansion:'none',filter:true,deepLinking:true})`,
  );
  for (const name of ['swagger-ui.css', 'swagger-ui-bundle.js']) {
    serve(
      '/docs/' + name,
      name.endsWith('.js') ? 'application/javascript' : 'text/css',
      readFileSync(require.resolve('swagger-ui-dist/' + name)),
    );
  }
}
