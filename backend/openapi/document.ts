import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { operations, security, treeNode, type Operation } from './operations.js';
import { editable, fleetType } from '../src/routes/admin-reporting.js';

type Schema = {
  type?: string | string[];
  format?: string;
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  minimum?: number;
  minLength?: number;
  pattern?: string;
  $ref?: string;
  [key: string]: unknown;
};
function schema(input: z.ZodTypeAny): Schema {
  const { $schema, ...result } = zodToJsonSchema(input, {
    $refStrategy: 'none',
    target: 'jsonSchema7',
    dateStrategy: 'format:date-time',
  });
  return result as Schema;
}
const samples: Record<string, unknown> = {
  expiresInSeconds: 300,
  resendAfterSeconds: 30,
  amountPaise: 35782,
  totalPayablePaise: 35782,
  itemsTotalPaise: 30000,
  discountPercent: 0,
  mrpPaise: 30000,
  commissionBp: 500,
  commissionPaise: 1500,
  sellerReceivesPaise: 28500,
  onHand: 10,
  reserved: 1,
  available: 9,
  lowStockThreshold: 2,
  isLow: false,
  is_super: false,
  vehicle_type: 'cycle',
  provider: 'cashfree_sandbox',
  grossCapturedPaise: '35782',
  refundedToDatePaise: '0',
  netCollectedPaise: '35782',
  gross_paise: '30000',
  deductions_paise: '1500',
  net_paise: '28500',
  lines_total_paise: '28500',
  key: 'orders.slot_max_days_ahead',
  previous: 2,
  value: 3,
  action: 'admin.login',
  entity_type: 'admin_account',
  phone: '+919000000001',
  email: 'demo@example.test',
  password: 'DemoOnly!2026',
  newPassword: 'NewDemoOnly!2026',
  pin: '4826',
  code: '123456',
  deviceId: 'demo-device',
  token: 'x'.repeat(43),
  name: 'Market Store',
  fullName: 'Demo User',
  reason: 'Verified incident',
  uri: 'otpauth://totp/Demo',
  addressText: 'Main market road',
  deliveryAddressText: 'Main market road',
  deliveryLat: 27.5,
  deliveryLng: 94.5,
  lat: 27.5,
  lng: 94.5,
  date: '2026-12-16',
  timezone: 'Asia/Kolkata',
  'Idempotency-Key': 'demo-order-attempt-001',
  pricePaise: 30000,
  qty: 1,
  limit: 20,
  offset: 0,
  slug: 'groceries',
  message: 'Instructions will be sent if registered.',
  productId: '22222222-2222-4222-8222-222222222222',
};
function sample(s: Schema, key = ''): unknown {
  if (s.const !== undefined) return s.const;
  if (s.default !== undefined) return s.default;
  if (s.enum) return s.enum[0];
  const choice = s.anyOf?.[0] ?? s.oneOf?.[0];
  if (choice) return sample(choice, key);
  if (s.$ref)
    return {
      categoryId: samples.productId,
      name: 'Groceries',
      slug: 'groceries',
      hotFood: false,
      children: [],
    };
  if (s.type === 'object')
    return Object.fromEntries((s.required ?? []).map((k) => [k, sample(s.properties![k]!, k)]));
  if (s.type === 'array')
    return ['issues', 'verified_documents'].includes(key) ? [] : [sample(s.items!)];
  if (Array.isArray(s.type) && s.type.includes('null')) return null;
  if (key in samples && !(s.type === 'string' && typeof samples[key] !== 'string'))
    return samples[key];
  if (s.format === 'date-time') return '2026-12-16T10:00:00Z';
  if (s.format === 'uuid') return '11111111-1111-4111-8111-111111111111';
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  if (type === 'boolean') return true;
  if (type === 'integer' || type === 'number') return Math.max(s.minimum ?? 0, 1);
  if (type === 'null') return null;
  if (s.pattern) return '100';
  return 'demo'.padEnd(s.minLength ?? 0, 'x');
}
const errors: Record<number, string> = {
  400: 'Validation error',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Resource not found',
  409: 'Conflict with current state',
  422: 'Unable to quote this cart',
  429: 'Too many requests',
  500: 'Internal server error',
  503: 'Service unavailable',
};
const errorSchema = schema(
  z.object({
    error: z.string(),
    issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  }),
);
function content(s: Schema, example = sample(s)) {
  return { 'application/json': { schema: s, example } };
}
function parameter(name: string, location: string, s: Schema, required: boolean) {
  return { name, in: location, schema: s, required, example: sample(s, name) };
}
function operation(o: Operation) {
  const { method, path, access } = o;
  const parameters = Array.from(path.matchAll(/\{(\w+)\}/g), (m) =>
    parameter(m[1]!, 'path', schema(m[1] === 'key' ? editable : m[1] === 'vehicleType' ? fleetType : z.string().uuid()), true),
  );
  if (o.query) {
    const query = schema(o.query);
    for (const [key, value] of Object.entries(query.properties ?? {}))
      parameters.push(parameter(key, 'query', value, query.required?.includes(key) ?? false));
  }
  for (const [key, value] of Object.entries(o.headers ?? {}))
    parameters.push(parameter(key, 'header', schema(value), !value.isOptional()));
  const body = o.body ? schema(o.body) : undefined;
  if (path === '/seller/products/{id}' && body) body.minProperties = 1;
  if (path === '/admin/accounts/{id}' && body) body.properties!.roles!.uniqueItems = true;
  const response = schema(o.response);
  if (path === '/catalogue/categories')
    response.properties!.categories!.items = { $ref: '#/components/schemas/Category' };
  const securityRequirements = security(access);
  const codes = new Set([500, ...(o.errors ?? [])]);
  if (path !== '/health') {
    if (!path.startsWith('/webhooks')) codes.add(429);
    if (body || parameters.length) codes.add(400);
    if (securityRequirements.length) codes.add(401);
    if (securityRequirements.length && !path.startsWith('/webhooks')) codes.add(403);
    if (path.includes('{') || path.startsWith('/seller/')) codes.add(404);
    if (method !== 'get' && !path.startsWith('/webhooks')) codes.add(409);
  }
  const responses: Record<string, unknown> = {};
  for (const status of codes)
    responses[status] =
      path === '/health' && status === 503
        ? {
            description: 'Database unavailable',
            content: content(
              schema(z.object({ status: z.literal('degraded'), db: z.literal('error') })),
            ),
          }
        : { $ref: '#/components/responses/Error' + status };
  const success = content(response, o.output);
  responses[o.created ? 201 : 200] = {
    description: o.created ? 'Created' : 'Success',
    content: success,
  };
  if (path === '/orders')
    responses[200] = { description: 'Replay of the original order', content: success };
  const tag =
    path.startsWith('/webhooks') || path.endsWith('/pay') || path.endsWith('/payment')
      ? 'Payments'
      : path.split('/')[1]!;
  return {
    operationId:
      method +
      path.replace(/\{(\w+)\}/g, 'by-$1').replace(/[/-](\w)/g, (_, c: string) => c.toUpperCase()),
    summary: o.summary,
    tags: [tag],
    description: [access + '.', o.note].filter(Boolean).join(' '),
    security: securityRequirements,
    parameters,
    ...(body ? { requestBody: { required: path !== '/seller/orders/{id}/accept', content: content(body, o.example) } } : {}),
    responses,
  };
}
const paths: Record<string, Record<string, ReturnType<typeof operation>>> = {};
for (const o of operations) (paths[o.path] ??= {})[o.method] = operation(o);
const Category = schema(treeNode);
Category.properties!.children!.items = { $ref: '#/components/schemas/Category' };
export const document = {
  openapi: '3.1.0',
  info: {
    title: 'NijoMart API',
    version: '0.1.0',
    description:
      'Development API. Use synthetic data. Try it out sends real requests to the current backend. Use a device bearer for customers, sellers, drivers and admin enrollment. Use the separate admin bearer after admin login. Paise and bigint fields returned as strings preserve precision.',
  },
  servers: [{ url: '/' }],
  paths,
  components: {
    schemas: { Category },
    securitySchemes: {
      DeviceBearer: {
        type: 'http',
        scheme: 'bearer',
        description: 'Phone verification or driver login token',
      },
      AdminBearer: {
        type: 'http',
        scheme: 'bearer',
        description: 'Admin login or reauthentication token',
      },
      GatewaySignature: {
        type: 'apiKey',
        in: 'header',
        name: 'x-webhook-signature',
        description: 'Generated by the configured gateway over the exact body',
      },
    },
    responses: Object.fromEntries(
      Object.entries(errors).map(([code, message]) => [
        'Error' + code,
        { description: message, content: content(errorSchema, { error: message }) },
      ]),
    ),
  },
};
