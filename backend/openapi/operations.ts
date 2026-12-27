import { releaseBody } from '../src/routes/emergency.js';
import { problemBody, resolveBody, reportsQuery, problemCategories } from '../src/routes/problems.js';
import {evidence,returnConfirmation} from '../src/services/recovery.js';
import * as acct from '../src/routes/accounts.js';
import { locationSchema } from '../src/routes/availability.js';
import { pushTokenBody } from '../src/routes/driver-push.js';
import { z } from 'zod';
import * as auth from '../src/routes/auth.js';
import * as customerAuth from '../src/routes/customer-auth.js';
import * as onboarding from '../src/routes/onboarding.js';
import * as accountRecovery from '../src/routes/account-recovery.js';
import * as driver from '../src/routes/driver.js';
import * as catalogue from '../src/routes/catalogue.js';
import * as shops from '../src/routes/shops.js';
import * as products from '../src/routes/products.js';
import { quoteBodySchema } from '../src/routes/quotes.js';
import { keySchema, orderBodySchema } from '../src/routes/orders.js';
import * as admin from '../src/routes/admin-auth.js';
import { page, issue, reason } from '../src/routes/admin-reviews.js';
import { claimBody, claimKind } from '../src/services/claims.js';
import { change, editable, deliveryRule, ruleChange, capacityChange, fleetType } from '../src/routes/admin-reporting.js';

const str = z.string(),
  n = z.number().int(),
  bool = z.boolean(),
  id = str.uuid(),
  time = str.datetime({ offset: true });
const nullable = str.nullable(),
  maybeTime = time.nullable(),
  money = str.regex(/^-?\d+$/);
const obj = z.object,
  list = z.array;
const device = 'Device session',
  owner = 'Device session of a shop owner or manager',
  member = 'Device session of an active shop member';
const root = 'Super Admin',
  fresh = 'Super Admin with fresh verification',
  ops = 'Operations or Super Admin',
  finance = 'Finance or Super Admin',
  support = 'Support, Operations or Super Admin',
  anyAdmin = 'Any admin';
const guest = 'Public',
  signed = 'Signed gateway callback';
type Options = {
  body?: z.ZodTypeAny;
  query?: z.ZodTypeAny;
  note?: string;
  created?: boolean;
  headers?: Record<string, z.ZodTypeAny>;
  example?: unknown;
  output?: unknown;
  errors?: number[];
};
export type Operation = Options & {
  method: string;
  path: string;
  summary: string;
  access: string;
  response: z.ZodTypeAny;
};
export const operations: Operation[] = [];
function route(
  key: string,
  summary: string,
  access: string,
  response: z.ZodTypeAny,
  options: Options = {},
) {
  const [method, path] = key.split(' ') as [string, string];
  operations.push({ method, path, summary, access, response, ...options });
}
route('post /auth/logout', 'Revoke this device session', device, obj({ revoked: bool }));
const ok = obj({ ok: z.literal(true) });
const session = { token: str, expiresAt: time };
const login = obj({ ...session, user: obj({ id, phone: str, fullName: nullable }) });
route(
  'get /health',
  'Check API and database health',
  guest,
  obj({ status: z.literal('ok'), db: z.literal('ok') }),
  { errors: [503] },
);
route(
  'post /auth/otp/request',
  'Request a phone code',
  guest,
  obj({ expiresInSeconds: n, resendAfterSeconds: n, codeDigits: n }),
  {
    body: auth.requestOtpBodySchema,
    errors: [403, 503],
    note: 'Use an Indian mobile number. The default purpose is signup.',
  },
);
route('post /auth/otp/verify', 'Verify the code and start a device session', guest, login, {
  body: auth.verifyOtpBodySchema,
  errors: [401, 403],
});
route(
  'get /auth/me',
  'Read the current device identity',
  device,
  obj({ userId: id, roles: list(z.enum(['customer', 'seller', 'driver'])) }),
);
const customerIdentity = obj({id,phone:str,fullName:nullable,phoneVerified:bool});
const customerSession = obj({...session,deviceToken:str.nullable(),user:customerIdentity});
route('post /auth/customer/register','Register a prepaid-only customer without SMS OTP',guest,customerSession,{
  body:customerAuth.customerRegisterBody,example:{phone:'+919876541221',confirmPhone:'+919876541221',fullName:'Synthetic Customer',password:'Example long password phrase',pin:'4286',deviceId:'example-device-id'},created:true,errors:[404,409],
  note:'Disabled in PIN mode. Both normalized phone entries must match. New account only; cannot overwrite existing identity. Phone verification is optional for prepaid orders.'});
route('post /auth/customer/login','Sign in with customer password',guest,customerSession,{
  body:customerAuth.customerLoginBody,example:{phone:'+919876541221',password:'Example long password phrase',deviceId:'example-device-id'},errors:[401],note:'Supply a new four-digit PIN only to enable quick login on this device. The web bridge adds the trusted-device secret automatically; devices that never signed in are slowed after repeated wrong passwords.'});
route('post /auth/customer/login/pin','Quick login with trusted device secret and MPIN',guest,customerSession,{
  body:customerAuth.customerPinBody,example:{deviceToken:'A'.repeat(43),pin:'4286'},errors:[401],note:'Device secret and session token rotate; never use a public device ID as a PIN credential.'});
route('get /auth/customer/status','Read current customer mobile verification status',device,customerIdentity);
route('post /auth/customer/phone-verification','Generate a one-time WhatsApp verification message code',device,
  obj({id,code:str,expiresAt:time}),{errors:[409],note:'Code is shown only to the signed-in customer. Send from the registered phone to the business account. No message is sent by the API.'});
route('get /admin/customer-phone-verifications','Review pending customer phone verification requests',support,
  list(obj({id,userId:id,phone:str,fullName:nullable,expiresAt:time})),{query:page});
route('post /admin/customer-phone-verifications/{id}/approve','Approve matched WhatsApp sender and code',support,ok,
  {body:customerAuth.customerVerifyBody,example:{senderPhone:'+919876541221',code:'482631'},errors:[409],note:'Fresh admin authentication required. Check the real sender number and code manually; approval is audited.'});
route('post /admin/auth-throttle/clear','Release a customer phone from the new-device password guessing limit',ops,
  obj({id:str,cleared:bool,reason:str}),{body:customerAuth.throttleClearBody,example:{identifier:'+919876541221',reason:'Owner verified by WhatsApp after repeated guesses'},
  note:'Fresh admin authentication required. Clears only the account-wide counters for devices that never signed in; audited.'});
const step = obj({ id, status: str, version: n });
const operatorSession = obj({ ...session, deviceToken: nullable, user: obj({ id, phone: str, fullName: nullable }) });
const appPath = '/admin/onboarding/applications';
const changed = [400, 404, 409];
const needsFresh = 'Fresh admin authentication required; audited. An administrator can never act on their own account.';
route(`post ${appPath}`, 'Start a seller or driver application', ops, step,
  { body: onboarding.applicationCreateBody, created: true, errors: [400, 409], note: needsFresh,
    example: { role: 'seller', phone: '+919876541231', fullName: 'Example Seller', loginId: 'np4k7q2m',
      shop: { name: 'Example Shop', addressText: 'Example market road', lat: 27.4, lng: 94.3 } } });
route(`get ${appPath}`, 'List applications and pending activation notices', ops,
  obj({ applications: list(obj({ id, role: str, phone: str, fullName: str, email: nullable, status: str, version: n,
    userId: id.nullable(), grantVersion: n.nullable(), loginId: nullable, vehicleType: nullable,
    driverStatus: nullable, documentsValidUntil: nullable, noticePending: bool })) }), { query: page });
route(`post ${appPath}/{id}/verify`, 'Record that documents and phone were checked off the system', ops, step,
  { body: onboarding.verifyBody, errors: changed, note: needsFresh, example: { version: 1, documentsVerified: true, phoneVerified: true } });
route(`post ${appPath}/{id}/approve`, 'Approve with a second administrator', ops,
  obj({ id, status: str, version: n, userId: id, loginId: nullable }),
  { body: onboarding.approveBody, errors: changed, note: needsFresh + ' A super admin may approve their own verification only with a written emergency reason.', example: { version: 2 } });
route(`post ${appPath}/{id}/activation`, 'Issue or reissue the one-time activation code', ops, obj({ code: str, expiresAt: time }),
  { body: onboarding.versionBody, errors: changed, note: needsFresh + ' Shown once; valid for 48 hours; a reissue cancels the old code.', example: { version: 3 } });
for (const [path, summary] of [['reject', 'Reject an application'], ['cancel', 'Cancel an application and its code']] as const)
  route(`post ${appPath}/{id}/${path}`, summary, ops, step,
    { body: onboarding.closeBody, errors: changed, note: needsFresh, example: { version: 1, reason: 'Applicant asked to stop' } });
route(`post ${appPath}/{id}/notice-sent`, 'Record that the account activated notice was sent', ops, ok, { errors: changed });
route('post /admin/operators/{id}/revoke', 'Remove one seller or driver role', ops, obj({ ok: z.literal(true), version: n }),
  { body: onboarding.revokeBody, errors: changed, note: needsFresh + ' Refused while orders or trips are active. {id} is the user ID.',
    example: { role: 'driver', version: 2, reason: 'Stopped working with NijoMart' } });
route('post /admin/onboarding/drivers/{id}/approve', 'Approve an onboarded driver from documents checked off the system', ops, ok,
  { body: onboarding.driverApprovalBody, errors: changed, note: needsFresh + ' {id} is the user ID. validUntil is the earliest expiry; the driver stops receiving work after it.',
    example: { documentsChecked: true, vehicleNumber: 'AS22AB1234', validUntil: '2027-12-31', reason: 'Licence and ID seen in person' } });
route('post /auth/operator/activate', 'Use a one-time code to set a password and PIN', guest,
  obj({ role: z.enum(['seller', 'driver']), ...operatorSession.shape }),
  { body: onboarding.activateBody, errors: [400, 401, 409, 429],
    example: { code: '7K3M-9QXA-2HNP-5TBC', password: 'Example-Passw0rd-phrase!', pin: '4286', deviceId: 'example-device-id' } });
route('post /auth/seller/login', 'Seller sign-in with login ID and password', guest, operatorSession,
  { body: onboarding.sellerLoginBody, errors: [400, 401, 409, 429],
    example: { loginId: 'np4k7q2m', password: 'Example-Passw0rd-phrase!', deviceId: 'example-device-id' } });
route('post /auth/seller/login/pin', 'Seller quick sign-in on a trusted device', guest, operatorSession,
  { body: onboarding.sellerPinBody, errors: [400, 401, 429], example: { loginId: 'np4k7q2m', pin: '4286', deviceToken: 'A'.repeat(43) } });
const driverSession = 'Device session after driver password or PIN login';
route('put /driver/push-token', 'Register or replace the current approved driver device push token', driverSession,
  obj({registered:z.literal(true)}), {body:pushTokenBody,example:{token:'ExpoPushToken[synthetic_example_token]'},errors:[403,409,503],
    note:'Requires an approved active driver, verified email, and password-authenticated current device. Registration is blocked during open offboarding. No token is returned.'});
route('delete /driver/push-token', 'Unregister push notifications for the current device', device,
  obj({registered:z.literal(false)}), {errors:[503]});
route('get /driver/availability', 'Read this device’s driver status', driverSession,
  obj({ status: z.enum(['pending','approved','suspended','removed']), vehicleType: str,
    bagCapacity:n, emailVerified:bool, online:bool, maxAgeSeconds:n }));
route('put /driver/availability', 'Go online or refresh a current GPS fix', driverSession,
  obj({ online: bool, expiresAt: time }), { body:locationSchema, errors:[403,409],
    note:'Requires verified email and driver approval. Send a fresh, non-mocked fix before expiry.' });
route('delete /driver/availability', 'Stop sharing location from this device', driverSession, obj({ online: bool }));
route('post /driver/register', 'Apply as a driver after phone verification', device, ok, {
  body: driver.registerBodySchema,
  errors: [403],
  note: 'Use 8–128 characters with uppercase, lowercase, a digit and a special character. Exclude your phone digits. Verify your email after registration.',
});
route('post /driver/email/verify', 'Confirm the email link', guest, ok, {
  body: driver.tokenBodySchema,
  errors: [401],
});
route('post /driver/email/resend', 'Send the driver email check again', driverSession, ok,
  { errors: [429], note: 'At most three emails an hour; does nothing once the address is verified.' });
route('post /driver/login', 'Sign in with a driver password', guest, login, {
  body: driver.passwordLoginBodySchema,
  errors: [401],
});
route(
  'post /driver/pin/set',
  'Set a device PIN',
  'Device session of a driver after password login',
  ok,
  {
    body: driver.setPinBodySchema,
    note: 'Use 4–6 digits. Avoid repeated or sequential digits.',
    errors: [401],
  },
);
route('post /driver/login/pin', 'Sign in on a previously verified device', guest, login, {
  body: driver.pinLoginBodySchema,
  errors: [401],
});
route('post /driver/password/forgot', 'Request password recovery', guest, obj({ message: str }), {
  body: obj({ email: str.email() }),
});
route('post /driver/password/reset', 'Reset the password and revoke device sessions', guest, ok, {
  body: driver.resetPasswordBodySchema,
  errors: [401],
});

const category = { categoryId: id, name: str };
export const treeNode = obj({ ...category, slug: str, hotFood: bool, children: list(z.unknown()) });
const publicShop = { shopId: id, name: str, isOpen: bool };
const nearby = { ...publicShop, approxDistanceM: n.nullable() };
const store = {
  ...nearby,
  description: nullable,
  logoUrl: nullable,
  coverUrl: nullable,
  landmark: nullable,
  addressText: str,
  opensAt: nullable,
  closesAt: nullable,
  reach: obj({ window: bool, onDemand: bool, food: bool }).nullable(),
  categories: list(obj(category)),
};
const area = { deliveryArea: obj({ inside: bool }).nullable() };
const paging = { total: n, limit: n, offset: n };
const prices = { pricePaise: n, mrpPaise: n.nullable() };
const item = {
  productId: id,
  name: str,
  ...prices,
  hotFood: bool,
  stock: z.enum(['in_stock', 'low', 'sold_out']),
  canOrder: bool,
};
const product = obj({
  ...item,
  description: nullable,
  imageUrl: nullable,
  unitLabel: nullable,
  discountPercent: n,
  category: obj(category),
  shop: obj(nearby),
});
const pin =
  'Send both lat and lng or omit both. Browse distances are approximate. Use POST /quotes for checkout.';
route(
  'get /catalogue/categories',
  'Browse the category tree',
  guest,
  obj({ categories: list(treeNode) }),
);
route(
  'get /catalogue/shops',
  'Browse shops including closed shops',
  guest,
  obj({ ...area, ...paging, shops: list(obj(store)) }),
  { query: catalogue.shopsQuery, note: pin },
);
route('get /catalogue/shops/{id}', 'View a public shop', guest, obj({ ...area, ...store }), {
  query: catalogue.pinQuery,
  note: pin,
});
route(
  'get /catalogue/products',
  'Search and sort products',
  guest,
  obj({ ...paging, products: list(product) }),
  { query: catalogue.productsQuery, note: pin },
);
route('get /catalogue/products/{id}', 'View a product and its shop', guest, product, {
  query: catalogue.pinQuery,
  note: pin,
});
route(
  'post /catalogue/cart/preview',
  'Refresh cart prices and availability',
  guest,
  obj({
    lines: list(
      z.union([
        obj({ ...item, qty: n, shop: obj(publicShop), reason: nullable }),
        obj({
          productId: id,
          qty: n,
          canOrder: z.literal(false),
          reason: z.literal('unavailable'),
        }),
      ]),
    ),
    itemsTotalPaise: n,
    hasHotFood: bool,
    issues: list(str),
  }),
  {
    body: catalogue.previewBody,
    note: 'Display only. Submit product IDs and quantities without prices.',
  },
);

const mode = z.enum(['on_demand', 'window']);
const orderState = z.enum(['pending_payment', 'placed', 'completed', 'cancelled']);
const paymentState = z.enum(['unpaid', 'paid', 'failed', 'partially_refunded', 'refunded']);
const demoId = '11111111-1111-4111-8111-111111111111';
route('get /delivery/windows', 'List currently bookable India delivery windows', device,
  obj({ slots: list(obj({ slotStart: time, slotEnd: time })) }),
  { note: 'Submit both timestamps unchanged. Order placement checks the cutoff again.',
    output: { slots: [{ slotStart: '2026-12-17T02:30:00Z', slotEnd: '2026-12-17T04:30:00Z' }] } });
const state = { orderId: id, status: orderState, paymentStatus: paymentState };
route(
  'post /quotes',
  'Calculate the checkout price',
  device,
  obj({
    additionalTripFeePaise: n.nullable(),
    load: obj({
      totalGrams: n, vehicles: list(str), trips: n.nullable(), checkoutAllowed: bool,
      status: z.enum(['single_trip','multiple_trips','manual_review']),
      lines: list(obj({ productId: id, qty: n, grams: n, estimated: bool, deliveryClass: str, handling: nullable })),
    }),
    quoteId: id,
    expiresAt: time,
    mode,
    distanceM: n,
    townPricing: bool,
    itemsTotalPaise: n,
    platformFeePaise: n,
    deliveryFeePaise: n,
    extraPickupFeePaise: n,
    gstPaise: n,
    totalPayablePaise: n,
    ruleVersion: n,
  }),
  {
    body: quoteBodySchema,
    note: 'Only checkoutAllowed quotes can be placed. Multi-trip estimates include an extra base fee per additional trip. Manual review has no final freight price. Vehicles indicate weight eligibility only.',
    errors: [422],
    output: {
      additionalTripFeePaise: 0,
      load: {totalGrams: 500, vehicles: ['bike','cycle','scooty','tum_tum'], trips: 1,
        checkoutAllowed: true, status: 'single_trip', lines: [{
          productId: '11111111-1111-4111-8111-111111111111', qty: 1, grams: 500,
          estimated: true, deliveryClass: 'standard', handling: null,
        }]},
      quoteId: '11111111-1111-4111-8111-111111111111',
      expiresAt: '2026-12-16T10:10:00Z',
      mode: 'on_demand',
      distanceM: 500,
      townPricing: true,
      itemsTotalPaise: 30000,
      platformFeePaise: 900,
      deliveryFeePaise: 4000,
      extraPickupFeePaise: 0,
      gstPaise: 882,
      totalPayablePaise: 35782,
      ruleVersion: 1,
    },
  },
);
route(
  'post /orders',
  'Place an order or retry with the same key',
  device,
  obj({ ...state, orderNo: n, totalPayablePaise: n }),
  {
    body: orderBodySchema,
    created: true,
    headers: { 'Idempotency-Key': keySchema },
    note: 'Reuse the original key and payload after a timeout. Send both slotStart and slotEnd for window orders. Prices and availability are rechecked.',
    errors: [404, 422],
  },
);
const checkout = { orderId: id, amountPaise: n, gatewayOrderId: str };
route(
  'post /orders/{id}/pay',
  'Start checkout for your unpaid order',
  device,
  z.union([
    obj({ ...checkout, provider: str, paymentSessionId: str, environment: z.literal('sandbox') }),
    obj({ ...checkout, paymentUrl: str }),
  ]),
  { errors: [422, 503] },
);
route('get /orders/{id}/payment', 'Check your order payment status', device, obj(state));
route(
  'post /orders/{id}/cancel',
  'Cancel an eligible order and check refunds',
  device,
  obj({ ...state, refunds: list(obj({ status: str, amountPaise: n })) }),
  {
    errors: [503],
    output: {
      orderId: demoId,
      status: 'cancelled',
      paymentStatus: 'refunded',
      refunds: [{ status: 'completed', amountPaise: 35782 }],
    },
  },
);
const cashfree = obj({
  type: z.enum([
    'PAYMENT_SUCCESS_WEBHOOK',
    'PAYMENT_FAILED_WEBHOOK',
    'PAYMENT_USER_DROPPED_WEBHOOK',
  ]),
  data: obj({
    order: obj({ order_id: str, order_currency: z.literal('INR') }).passthrough(),
    payment: obj({
      cf_payment_id: z.union([str, n]),
      payment_currency: z.literal('INR'),
      payment_amount: z.number(),
      payment_status: str,
    }).passthrough(),
  }).passthrough(),
}).passthrough();
const mock = obj({
  eventId: str,
  type: z.enum(['captured', 'failed']),
  gatewayOrderId: str,
  gatewayPaymentId: str,
  amountPaise: n,
});
route(
  'post /webhooks/payments',
  'Receive a payment provider event',
  signed,
  obj({ result: z.enum(['confirmed', 'duplicate', 'noted', 'unknown_order', 'refund_due']) }),
  {
    body: z.union([cashfree, mock]),
    headers: { 'x-webhook-timestamp': str.optional() },
    note: 'Provider only. Cashfree requires the timestamp and signature over the exact request bytes. Cashfree payment_amount is in INR. The mock adapter accepts amountPaise.',
    errors: [401, 503],
    example: {
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: {
        order: { order_id: 'demo_123', order_currency: 'INR' },
        payment: {
          cf_payment_id: '123',
          payment_currency: 'INR',
          payment_amount: 357.82,
          payment_status: 'SUCCESS',
        },
      },
    },
  },
);

const shop = {
  ...publicShop,
  phone: nullable,
  addressText: str,
  landmark: nullable,
  description: nullable,
  lat: z.number(),
  lng: z.number(),
  status: z.enum([
    'pending_verification',
    'approved',
    'rejected',
    'draft',
    'agreement_signed',
    'catalog_setup',
  ]),
  rejectionReason: nullable,
  openingTime: nullable,
  closingTime: nullable,
};
route('post /seller/apply', 'Submit a shop for approval', device, obj(shop), {
  created: true,
  body: shops.applicationSchema,
});
route('get /seller/shop', 'Read the managed shop or a limited staff profile', member,
  z.union([
    obj({ ...shop, memberRole: z.enum(['owner', 'manager']) }),
    obj({ ...publicShop, addressText: str, status: z.literal('approved'), memberRole: z.literal('staff') }),
  ]),
);
route('patch /seller/shop', 'Change shop details or opening state', owner, obj(shop), {
  body: shops.changesSchema,
  example: { isOpen: true },
});
route(
  'get /seller/categories',
  'Read category commission rules',
  device,
  obj({
    categories: list(
      obj({
        ...category,
        deliveryClass: str,
        defaultWeightG: n.nullable(),
        parentId: id.nullable(),
        slug: str,
        commissionBp: n,
        commissionZeroAtMrp: bool,
        isHotFood: bool,
      }),
    ),
  }),
);
const breakdown = { ...prices, commissionBp: n, commissionPaise: n, sellerReceivesPaise: n };
const inventory = obj({
  ...breakdown,
  productId: id,
  categoryId: id,
  categoryName: str,
  packedWeightG: n.nullable(), handling: nullable, deliveryClass: str,
  name: str,
  description: nullable,
  imageUrl: nullable,
  sku: nullable,
  unitLabel: nullable,
  isHotFood: bool,
  isActive: bool,
  isAvailable: bool,
  trackStock: bool,
  stock: obj({ onHand: n, available: n, reserved: n, lowStockThreshold: n, isLow: bool }),
  createdAt: time,
});
route(
  'get /seller/products',
  'List your inventory',
  owner,
  obj({ ...paging, products: list(inventory) }),
  { query: products.listSchema },
);
route('post /seller/products', 'Create a product in an approved shop', owner, inventory, {
  created: true,
  body: products.createSchema,
});
route(
  'post /seller/products/preview-price',
  'Preview commission for one unit',
  owner,
  obj(breakdown),
  { body: products.previewSchema },
);
route('get /seller/products/{id}', 'Read an inventory item', owner, inventory);
route('patch /seller/products/{id}', 'Update one or more product fields', owner, inventory, {
  body: products.changesSchema,
  example: { pricePaise: 30000 },
});
route(
  'put /seller/products/{id}/stock',
  'Set absolute stock including reserved units',
  owner,
  inventory,
  { body: products.stockSchema },
);
route(
  'get /seller/products/{id}/stock-history',
  'Read inventory movements',
  owner,
  obj({
    movements: list(
      obj({
        movementId: n,
        type: str,
        availableDelta: n,
        reservedDelta: n,
        availableAfter: n,
        reservedAfter: n,
        note: nullable,
        createdAt: time,
      }),
    ),
  }),
  { query: products.movementsSchema },
);
route(
  'get /seller/orders',
  'List active shop orders',
  member,
  list(
    obj({
      id,
      shop_id: id,
      status: z.enum(['awaiting_shop', 'accepted', 'ready_for_pickup']),
      items_total_paise: money,
      seller_payable_paise: money.optional(),
      member_role: z.enum(['owner', 'manager', 'staff']),
      accepted_at: maybeTime,
      prep_minutes: n,
      ready_deadline: maybeTime,
      order_no: money,
      mode,
      slot_start: maybeTime,
      slot_end: maybeTime,
      placed_at: maybeTime,
      window_moved: bool,
      items: list(obj({ name: str, qty: n, unitPricePaise: n })).nullable(),
    }),
  ),
);
const explanation = obj({ reason: str.min(1).max(300) }).strict();
for (const [action, title] of Object.entries({
  accept: 'Accept a shop order',
  ready: 'Mark a shop order ready for pickup',
  reject: 'Reject an unaccepted shop order',
  cancel: 'Cancel an accepted shop order before pickup',
  explain: 'Submit the seller explanation for a fine',
})) {
  const restricted = !['accept', 'ready'].includes(action);
  route(
    'post /seller/orders/{id}/' + action,
    title,
    restricted ? owner : member,
    action === 'explain' ? obj({ id, submitted: bool }) : obj({ id, status: str }),
    {
      output:
        action === 'explain'
          ? undefined
          : {
              id: demoId,
              status:
                action === 'accept'
                  ? 'accepted'
                  : action === 'ready'
                    ? 'ready_for_pickup'
                    : 'rejected',
            },
      body: restricted ? explanation : action==='accept'?obj({prepMinutes:n.min(0).max(20).optional()}):undefined,
      example:action==='accept'?{prepMinutes:10}:undefined,
      note: 'Use the shop order ID from GET /seller/orders.',
    },
  );
}
const fine = {
  shop_order_id: id,
  shop_id: id,
  amount_paise: n,
  status: z.enum(['pending', 'approved', 'waived', 'deducted']),
  reason: str,
  explain_until: time,
  seller_explanation: nullable,
};
route('get /seller/fines', 'Read fines and explanation deadlines', owner, list(obj(fine)));

const invitation = { token: admin.token };
const revoked = obj({ revoked: bool });
const roles = list(z.enum(['super', 'operations', 'support', 'finance']));
route(
  'post /admin/auth/enroll',
  'Start authenticator enrollment',
  device,
  obj({ secret: str, uri: str }),
  {
    body: obj(invitation).strict(),
    note: 'Use the invited device account. The secret is returned once.',
    errors: [503],
  },
);
route('post /admin/auth/activate', 'Activate the invitation', device, obj({ activated: bool }), {
  body: obj({ ...invitation, password: admin.password, code: admin.code }).strict(),
  errors: [503],
});
route('post /admin/auth/login', 'Start a separate admin session', guest, obj(session), {
  output: { token: 'adm.example', expiresAt: '2026-12-16T18:00:00Z' },
  body: admin.credentials,
  errors: [401, 503],
  note: 'Use a new six-digit authenticator code after activation.',
});
route(
  'post /admin/auth/reauthenticate',
  'Refresh verification and replace your bearer',
  anyAdmin,
  obj(session),
  {
    output: { token: 'adm.example', expiresAt: '2026-12-16T18:00:00Z' },
    body: admin.credentials,
    errors: [503],
  },
);
route(
  'get /admin/auth/me',
  'Read admin roles and verification freshness',
  anyAdmin,
  obj({ userId: id, roles, fresh: bool }),
);
route('post /admin/auth/logout', 'Revoke the current admin session', anyAdmin, revoked);
route(
  'get /admin/accounts',
  'List admin accounts and delegated permissions',
  root,
  obj({
    accounts: list(
      obj({ user_id: id, email: str, enabled: bool, is_super: bool, roles: list(admin.delegated) }),
    ),
  }),
);
route(
  'post /admin/invitations',
  'Invite a phone-verified user',
  fresh,
  obj({ invitationId: id, ...session }),
  {
    body: obj({
      userId: id,
      email: admin.email,
      role: z.enum(['operations', 'finance', 'support', 'super']),
    }).strict(),
    errors: [503],
  },
);
route('delete /admin/invitations/{id}', 'Revoke a pending invitation', fresh, revoked);
route(
  'patch /admin/accounts/{id}',
  'Change another admin account and revoke its sessions',
  fresh,
  obj({ userId: id, enabled: bool }),
  {
    body: obj({ enabled: bool, roles: list(admin.delegated).min(1).max(3).optional() }).strict(),
    note: 'Use the user ID. Roles must be distinct. Omit roles for a Super Admin.',
  },
);
route(
  'get /admin/dashboard',
  'Read dashboard sections for your roles',
  anyAdmin,
  obj({
    asOf: time,
    timezone: str,
    orders: obj({ placedToday: n, active: n }),
    customers: obj({ uniqueBuyersToday: n }).optional(),
    openIssues: n.optional(),
    operations: obj({
      shopsPending: n,
      shopsPaused: n,
      pendingFines: n,
      driversPending: n,
      driversOnlineRecent: n,
    }).optional(),
    finance: obj({
      grossCapturedTodayPaise: money,
      pendingRefunds: n,
      failedRefunds: n,
      pendingRefundPaise: money,
      readyPayouts: n,
    }).optional(),
  }),
  {
    output: {
      asOf: '2026-12-16T10:00:00Z',
      timezone: 'Asia/Kolkata',
      orders: { placedToday: 8, active: 3 },
      customers: { uniqueBuyersToday: 6 },
      openIssues: 1,
      operations: {
        shopsPending: 1,
        shopsPaused: 0,
        pendingFines: 2,
        driversPending: 0,
        driversOnlineRecent: 4,
      },
      finance: {
        grossCapturedTodayPaise: '120000',
        pendingRefunds: 1,
        failedRefunds: 0,
        pendingRefundPaise: '2000',
        readyPayouts: 2,
      },
    },
    note: 'Support and Operations see customers and open issues. Operations and Finance see their own sections. Super Admins see all. Daily totals use Asia/Kolkata.',
  },
);
route(
  'get /admin/shops',
  'List shop applications',
  ops,
  obj({ shops: list(obj({ ...shop, ownerPhone: str })) }),
  { query: shops.listSchema },
);
const policy = 'Only Super Admins may decide for their own shops.';
route(
  'post /admin/shops/{id}/approve',
  'Approve a shop application',
  ops,
  obj({ ...shop, status: z.literal('approved') }),
  { note: policy },
);
route(
  'post /admin/shops/{id}/reject',
  'Reject a shop application',
  ops,
  obj({ ...shop, status: z.literal('rejected') }),
  { body: shops.rejectSchema, note: policy },
);
route(
  'post /admin/shops/{id}/reopen',
  'Reopen a shop paused for failures',
  ops,
  obj({ id, isOpen: bool }),
  { note: policy },
);
route(
  'post /admin/shop-orders/{id}/exempt',
  'Exempt a verified incident and waive any pending fine',
  fresh,
  obj({ id, exempt: bool }),
  { body: explanation },
);
const order = {
  id,
  order_no: money,
  status: orderState,
  mode,
  payment_status: paymentState,
  created_at: time,
  placed_at: maybeTime,
};
route('get /admin/orders', 'Review orders by status', support, obj({ orders: list(obj(order)) }), {
  query: page.extend({ status: orderState.optional() }),
});
route(
  'get /admin/orders/{id}',
  'Inspect order and shop progress',
  support,
  obj({
    ...order,
    completed_at: maybeTime,
    cancelled_at: maybeTime,
    shops: list(obj({ id, shopId: id, status: str })),
  }),
);
const driverStatus = z.enum(['pending', 'approved', 'suspended', 'removed']);
route(
  'get /admin/drivers',
  'Review driver verification status',
  ops,
  obj({
    drivers: list(
      obj({
        user_id: id,
        vehicle_type: str,
        status: driverStatus,
        created_at: time,
        verified_documents: list(str),
      }),
    ),
  }),
  { query: page.extend({ status: driverStatus.default('pending') }) },
);
const issueStatus = z.enum(['open', 'approved', 'rejected', 'resolved']);
route('get /customer/orders/{id}/claims','Read own item claim eligibility and refund status',device,obj({
  orderId:id,reportUntil:maybeTime,items:list(obj({id,shopOrderId:id,name:str,quantity:n,unitPricePaise:money,perishable:bool,canClaim:bool})),
  claims:list(obj({id,itemId:id,kind:claimKind,quantity:n,description:str,status:issueStatus,bearer:nullable,amountPaise:money,
    approvedQuantity:n.nullable(),createdAt:time,decisionDueAt:time,refundId:id.nullable(),refundStatus:nullable,refundBearer:nullable})),
}),{errors:[404],note:'Only the order owner. Claim eligibility expires at the configured report window. Amounts are paise strings.'});
route('post /customer/orders/{id}/claims','Report a missing or damaged delivered item with photo evidence',device,
  obj({id,status:z.literal('open'),amountPaise:money,decisionDueAt:time}),{body:claimBody,created:true,errors:[404,409],
  note:'Submit one claim per delivered item line. The server computes the amount from purchased unit price and claimed quantity. JPEG base64 maximum 150 KB. No refund is sent until review.'});
route('get /admin/issues/{id}/evidence','Read protected claim photo',support,obj({image:str}),
  {errors:[404],note:'Private JPEG base64; access is audited. No public storage URL.'});
route(
  'get /admin/issues',
  'List reported problems',
  support,
  obj({
    issues: list(
      obj({
        id,
        order_id: id,
        shop_order_id: id.nullable(),
        order_item_id: id.nullable(),
        reason: str,
        status: issueStatus,
        bearer: nullable,
        has_photo: bool,
        created_at: time,
        decided_at: maybeTime,
        claim_kind: claimKind.nullable(),
        claim_qty: n.nullable(),
        approved_qty: n.nullable(),
        refund_paise: money.nullable(),
        decision_due_at: maybeTime,
        overdue: bool,
        refund_id: id.nullable(),
        refund_status: nullable,
        refund_bearer: nullable,
      }),
    ),
  }),
  { query: page.extend({ status: issueStatus.default('open') }) },
);
route(
  'post /admin/issues/{id}/decision',
  'Record responsibility for an issue',
  fresh,
  obj({ id, status: str, reason: str, bearer: str.optional(), approvedQuantity:n.optional(), refundId:id.optional(), amountPaise:money.optional(), refundBearer:str.optional(),platformFundsDriverFault:z.literal(true).optional() }),
  {
    body: issue,
    output: { id: demoId, status: 'approved', reason: 'Verified incident', bearer: 'seller' },
    note: 'Fresh Super Admin verification. Structured item claims queue exactly one refund after approval, with optional partial approvedQuantity. Driver fault requires explicit platform funding confirmation (no automatic driver deductions). Legacy operational reports remain decision-only. Rejection queues no refund.',
  },
);
route(
  'get /admin/fines',
  'Review pending fines and seller explanations',
  ops,
  obj({ fines: list(obj({ id, ...fine, admin_remark: nullable, reviewed_at: maybeTime })) }),
  {
    query: page.extend({
      status: z.enum(['pending', 'approved', 'waived', 'deducted']).default('pending'),
    }),
  },
);
route(
  'post /admin/fines/{id}/decision',
  'Approve or waive a pending fine',
  fresh,
  obj({ id, status: z.enum(['approved', 'waived']), reason: str }),
  {
    body: obj({ status: z.enum(['approved', 'waived']), reason }).strict(),
    note: 'Approval must wait until the explanation deadline.',
  },
);
route('get /admin/delivery-rules', 'Read category and vehicle load rules', root, obj({
  categories: list(obj({ id, name: str, deliveryClass: str, defaultWeightG: n.nullable() })),
  vehicles: list(obj({ vehicleType: fleetType, maxLoadG: n })),
}));
route('patch /admin/delivery-rules/categories/{id}', 'Change category weight rules', fresh,
  obj({ id, previous: deliveryRule, value: deliveryRule, reason: str }), { body: ruleChange, errors: [409] });
route('patch /admin/delivery-rules/vehicles/{vehicleType}', 'Change vehicle capacity in grams', fresh,
  obj({ id: fleetType, previous: n, value: n, reason: str }), { body: capacityChange, errors: [409] });
route(
  'get /admin/settings',
  'Read operating settings and editable keys',
  root,
  obj({
    editable: list(editable),
    settings: list(obj({ key: str, value: z.union([n, list(str)]), updated_at: time })),
  }),
);
route(
  'patch /admin/settings/{key}',
  'Change a setting if its previous value matches',
  fresh,
  obj({ id: editable, previous: n, value: n, reason: str }),
  {
    body: change,
    note: 'Booking horizon 1–7 days. Cutoff 15–180 minutes. Reload after a conflict.',
    example: { expected: 2, value: 3, reason: 'Pilot schedule' },
  },
);
route(
  'get /admin/audit',
  'List audit event metadata',
  root,
  obj({
    events: list(
      obj({
        id: money,
        actor_id: id.nullable(),
        action: str,
        entity_type: str,
        entity_id: nullable,
        created_at: time,
      }),
    ),
  }),
  { query: page },
);
route('get /admin/reports/financial-reconciliation','Reconcile internal V1 financial ledger',finance,
  obj({internalOk:bool,externalBankReconciled:z.literal(false),taxReviewRequired:z.literal(true),
    checks:obj({emptyTransactions:n,unbalancedTransactions:n,unallocatedCompletedOrders:n,unallocatedRecoveryOrders:n,terminalOrNegativeHolds:n,
      captureMismatches:n,refundMismatches:n,sellerPaymentMismatches:n,driverEarningMismatches:n,
      unclassifiedDriverAdjustments:n,legacyDriverPayouts:n,sellerLiabilityMismatches:n,driverAccrualMismatches:n,
      refundLiabilityMismatch:n,driverBatchLiabilityMismatch:n,orderAllocationMismatches:n,driverBatchJournalMismatches:n,cancelledStatementMismatches:n,claimReservationMismatches:n}),
    totals:obj({gatewayClearing:money,bankRecordedNet:money,orderHold:money,refundPayable:money,expectedRefundPayable:money,
      sellerPayable:money,driverAccruedPayable:money,driverBatchedPayable:money,expectedDriverBatchedPayable:money,
      bookedGst:money,platformFeeIncome:money,commissionIncome:money,deliveryFeeIncome:money,
      reattemptFeeIncome:money,driverCompensationCost:money,platformClaimCost:money,deliveryContribution:money})}),
  {note:'Internal ledger only, all amounts integer paise. Historical/unclassified events are flagged; does not certify external bank matching or tax treatment.'});
route(
  'get /admin/reports/daily',
  'Review daily collections in India time',
  finance,
  obj({
    date: str,
    timezone: str,
    ordersPlaced: n,
    captureCount: n,
    grossCapturedPaise: money,
    refundedToDatePaise: money,
    netCollectedPaise: money,
  }),
  {
    query: obj({ date: str.date().regex(/^20\d\d-/) }),
    note: 'Completed refunds are attributed to the capture day, including later refunds.',
  },
);
const refundStatus = z.enum([
  'requested',
  'approved',
  'processing',
  'completed',
  'rejected',
  'failed',
]);
route(
  'get /admin/refunds',
  'List refunds by status',
  finance,
  obj({
    refunds: list(
      obj({
        id,
        order_id: id,
        payment_id: id.nullable(),
        amount_paise: money,
        reason: str,
        status: refundStatus,
        created_at: time,
        updated_at: time,
      }),
    ),
  }),
  { query: page.extend({ status: refundStatus.optional() }) },
);
const payoutStatus = z.enum(['draft', 'ready', 'paid', 'failed', 'cancelled']),
  kind = z.enum(['seller', 'driver']);
const payout = {
  id,
  kind,
  owner_user_id: id,
  cutoff_at: time,
  gross_paise: money,
  deductions_paise: money,
  net_paise: money,
  status: payoutStatus,
  paid_at: maybeTime,
};
route('get /admin/payouts', 'Review payout batches', finance, obj({ payouts: list(obj(payout)) }), {
  query: page.extend({ status: payoutStatus.optional(), kind: kind.optional() }),
});
route(
  'get /admin/payouts/{id}',
  'Read a payout and its statement lines',
  finance,
  obj({
    ...payout,
    lines_total_paise: money,
    lines: list(obj({ refType: str, refId: id, amountPaise: money })),
  }),
  { query: page },
);

export function security(access: string) {
  if (access === guest) return [];
  if (access === signed) return [{ GatewaySignature: [] }];
  return access.startsWith(device) ? [{ DeviceBearer: [] }] : [{ AdminBearer: [] }];
}

route('get /driver/work','Read offers, active stops and total delivery earnings',driverSession,obj({
 earnedPaise:money,offers:list(obj({id,expiresAt:time,kind:str,bags:n,payPaise:money,distanceM:n})),
 active:obj({id,status:str,respondBy:maybeTime,arrivedAt:maybeTime,reported:bool,payPaise:money,stops:list(obj({id,kind:str,lat:z.number(),lng:z.number(),label:str,ready:bool}))}).nullable()
}));
route('post /driver/offers/{id}/accept','Accept a live offer',driverSession,ok);
route('post /driver/offers/{id}/reject','Decline a live offer',driverSession,ok);
route('get /admin/dispatch','Monitor live trips and escalated offers',ops,list(obj({id,orderId:id,driverId:id.nullable(),status:str,round:n,escalatedAt:maybeTime,roundUntil:maybeTime})));
route('post /driver/stops/{id}/pickup','Collect a ready shop order and commit its reserved stock',driverSession,ok);
route('post /orders/{id}/delivery-code','Show the customer a delivery code after pickup',device,obj({code:str,expiresAt:time}));
route('post /driver/trips/{id}/deliver','Verify the delivery code and record earnings',driverSession,ok,{body:obj({code:str.regex(/^[0-9]{6}$/)}).strict()});
route('post /driver/trips/{id}/release','Release before the first pickup and restart dispatch',driverSession,ok);
route('post /admin/dispatch/{id}/retry','Restart an escalated dispatch',ops,obj({id,ok:bool}));
const recoveryReason=obj({reason:str.trim().min(5).max(500)}).strict();
route('get /admin/attempts','Review unresolved customer absence or refusal reports, escalated returns first',ops,list(obj({id,order_id:id,reported_at:time,status:str,failure_kind:z.enum(['unavailable','refused']),retry_until:maybeTime,retry_paid_at:maybeTime,resolve_failures:n,resolve_error:str.nullable(),resolve_stopped_at:maybeTime,pending:n,escalated:n,confirmableItems:list(obj({shopOrderId:id,itemId:id,name:str,qty:n}))})));
route('get /seller/returns','List pending returns for your shops',member,list(obj({attempt_id:id,shop_order_id:id,name_snapshot:str,qty:n,perishable:bool})));
route('post /driver/stops/{id}/arrive','Start the five-minute wait after GPS verification at pickup',driverSession,ok);
route('post /admin/attempts/{id}/close','Verify contact evidence (or GPS arrival for a refusal), close attempt and credit driver once',ops,ok,{body:evidence,example:{reason:'Verified calls and delivery notice',calls:['2026-12-18T06:10:00Z','2026-12-18T06:14:00Z'],noticeAt:'2026-12-18T06:11:00Z'},note:'Fresh verification required. Verify distinct calls and notice against contact records.'});
route('post /admin/attempts/{id}/dispose','Approve disposal of pending perishables only',ops,ok,{body:recoveryReason,note:'Fresh verification required.'});
route('post /admin/attempts/{id}/confirm-returns','Confirm non-perishable goods returned after the seller deadline passed',ops,ok,{body:returnConfirmation,errors:[409],note:'Fresh verification required. Select shopOrderId for multi-shop attempts. Omit itemIds for all pending escalated non-perishables at that shop. Selections must match in full.'});
route('post /seller/attempts/{id}/return','Confirm goods returned to your shops',member,ok);
route('post /admin/attempts/{id}/retry-resolution','Retry a return resolution that stopped after repeated failures',ops,ok,{body:recoveryReason,errors:[409],note:'Fresh verification required. Fix the cause first.'});
route('post /admin/refunds/{id}/retry','Queue a provider-confirmed failed refund once',finance,ok,{body:recoveryReason,note:'Fresh verification required. Uses the existing refund liability.'});
route('post /orders/{id}/reattempt','Pay one delivery fee for non-perishables only',device,z.union([
 obj({...checkout,provider:str,paymentSessionId:str,environment:z.literal('sandbox')}),obj({...checkout,paymentUrl:str})
]),{note:'Pay within 30 minutes of verified closure. Dispatch waits for goods reconciliation.'});
route('post /driver/trips/{id}/check-in','Confirm a pre-pickup assignment',driverSession,ok);
route('post /driver/trips/{id}/arrive','Record arrival near the customer pin',driverSession,ok);
route('post /driver/trips/{id}/unavailable','Request operations review after the waiting period',driverSession,ok);
route('post /driver/trips/{id}/refused','Report that the customer refused the delivery; needs GPS arrival, no waiting period',driverSession,ok);

const accountCard=obj({id,name:str,imageUrl:nullable,shop:str,pricePaise:money,stock:str});
const supportRequest=obj({id,topic:str,message:str,response:nullable,createdAt:time,answeredAt:maybeTime});
route('get /account/profile','Read account identity and preferences',device,acct.prefs.extend({id,phone:str,email:nullable,emailVerified:bool,joinedAt:time,displayName:str}));
route('put /account/profile','Save preferences and clear history when tracking is off',device,ok,{body:acct.prefs});
route('get /account/sessions','See active devices without credentials',device,list(obj({id,current:bool,lastSeen:time,expiresAt:time})));
route('delete /account/sessions/{id}','Sign out another device',device,ok);
for(const role of ['customer','driver']){
 const guard=role==='driver'?driverSession:device;
 route('get /'+role+'/support','Review support requests and answers',guard,list(supportRequest));
 route('post /'+role+'/support','Ask operations for help',guard,obj({id}),{body:acct.ticket});
}
route('get /admin/support','Review unanswered support requests',support,list(supportRequest.extend({audience:str})));
route('post /admin/support/{id}/answer','Answer a support request',support,obj({id,ok:bool}),{body:acct.answer});
route('get /customer/addresses','List saved addresses',device,list(acct.address.extend({id,label:str,addressText:str})));
route('post /customer/addresses','Save a serviceable delivery address',device,obj({id}),{body:acct.address});
route('put /customer/addresses/{id}','Replace a saved address',device,obj({id}),{body:acct.address});
route('delete /customer/addresses/{id}','Remove a saved address',device,ok);
route('get /customer/saved','Wishlist, saved for later, favourite shops and recent views',device,obj({products:list(accountCard.extend({collection:str})),shops:list(obj({id,name:str,isOpen:bool})),recent:list(accountCard)}));
route('put /customer/saved/{id}','Save a product by product ID',device,ok,{body:acct.collection});
route('delete /customer/saved/{id}','Remove a product from a collection',device,ok,{query:acct.collection});
route('put /customer/favourites/{id}','Follow a shop',device,ok);
route('delete /customer/favourites/{id}','Unfollow a shop',device,ok);
route('put /customer/recent/{id}','Record a recently viewed product after opt-in',device,ok);
route('delete /customer/recent','Clear recently viewed products',device,ok);
route('get /customer/orders','Order history, shop progress, refund state and delivery-code eligibility',device,list(obj({id,number:str,createdAt:time,status:str,paymentStatus:str,mode:str,total:money,delivery:nullable,slotStart:maybeTime,slotEnd:maybeTime,canShowCode:bool,stars:n.nullable(),shops:list(obj({id,name:str,status:str,items:list(obj({id,name:str,qty:n,total:money}))})),refunds:list(obj({amount:money,status:str,reason:str}))})),{query:page});
route('post /customer/orders/{id}/feedback','Rate a completed delivery once',device,ok,{body:acct.rating,note:'Provide a reason tag for one or two stars.'});
route('get /customer/rewards','Read reward counters, rewards and claim status',device,obj({progress:list(obj({mode:str,count:n})),rewards:list(obj({id,mode:str,status:str,expiresAt:maybeTime})),issues:list(obj({id,orderId:id,reason:str,status:str,createdAt:time}))}));
route('get /driver/dashboard','Read driver details, performance, earnings, payout and verification history',driverSession,obj({
 profile:obj({name:nullable,phone:str,email:nullable,emailVerified:bool,vehicle:str,registration:nullable,capacity:n,status:str,rating:nullable,ratings:n,completed:n,cancellations:n,lowerPriorityUntil:maybeTime}),
 totals:obj({today:money,week:money,unbatched:money,lifetime:money}),
 documents:list(obj({type:str,verifiedAt:maybeTime})),payouts:list(obj({id,status:str,net:money,deductions:money,paidAt:maybeTime,cutoff:time,simulated:bool,gross:money,due:maybeTime,reference:nullable,lines:list(obj({id,trip:id.nullable(),at:time,kind:str,amount:money}))})),
 penalties:list(obj({id,status:str,amount:money,explanation:nullable,createdAt:time})),ledger:list(obj({id,amount:money,kind:str,createdAt:time}))
}));
route('get /driver/history','Read trip history without past delivery addresses',driverSession,list(obj({id,kind:str,status:str,assignedAt:maybeTime,completedAt:maybeTime,reason:nullable,bags:n,earned:money})),{query:page});
route('post /driver/penalties/{id}/explain','Submit an explanation for a proposed penalty',driverSession,ok,{body:acct.explanation});

import {sellerPreviewQuery} from '../src/routes/seller-preview.js';
const tally=obj({count:n,amount:money});
const nextBill=obj({sellerId:id,now:time,cutoff:time,due:time,deliveredBy:time,destinationVerified:bool,billable:tally,waiting:tally,
  held:tally,deductions:tally,net:money,willBill:bool,
  orders:list(obj({id,orderId:id,shopName:str,amount:money,deliveredAt:maybeTime,eligibleAt:time,basis:z.enum(['delivery','reattempt','retained_perishable']),billableAmount:money,heldAmount:money,waitingAmount:money,status:z.enum(['billable','waiting','held','partially_held'])}))});
const nextBillNote='Read only. Shows the next bill: Friday 13:00 IST (due Saturday 10:00) or Tuesday 19:00 IST (due Wednesday 19:00). Billable, waiting and held are remaining amounts, not original order totals. A known dispute holds only its amount; an unallocated or unknown dispute holds the affected balance. A partially held order contributes to both billable and held counts. Waiting amounts are inside the configured claim window. A total that is not positive makes no bill and rolls forward. Amounts are paise strings.';
route('get /admin/seller-settlements/preview','Preview one seller\'s next bill',finance,nextBill,{query:sellerPreviewQuery,note:nextBillNote});
import {billsQuery,payBody,failBody} from '../src/routes/seller-bills.js';
const sellerBill=obj({id,sellerId:id,shops:nullable,cutoff:time,due:time,gross:money,deductions:money,net:money,status:payoutStatus,
  reference:nullable,paidAt:maybeTime,failureReason:nullable,lines:n,destinationVerified:bool,overdue:bool});
route('get /admin/seller-bills','List seller bills, overdue first',finance,obj({now:time,bills:list(sellerBill)}),
  {query:billsQuery,note:'A bill closes Friday 13:00 IST (due Saturday 10:00) or Tuesday 19:00 IST (due Wednesday 19:00). Overdue has no fee. All amounts are paise strings.'});
const ownerSession='Device session of a signed-in seller; only the shop owner sees bills';
const statement=obj({id,cutoff:time,due:time,gross:money,deductions:money,net:money,state:z.enum(['paid','due','cancelled']),
  reference:nullable,paidAt:maybeTime,overdue:bool});
route('get /seller/bills','List your bills, newest first',ownerSession,obj({bills:list(statement)}),{query:page,note:'A bill closes Friday 13:00 IST (due Saturday 10:00) or Tuesday 19:00 IST (due Wednesday 19:00).'});
route('get /seller/bills/next','See what your next bill will contain',ownerSession,nextBill,{note:nextBillNote});
route('get /seller/bills/{id}','One bill with its orders and deductions',ownerSession,
  obj({id,cutoff:time,due:time,gross:money,deductions:money,net:money,state:z.enum(['paid','due','cancelled']),reference:nullable,
    paidAt:maybeTime,overdue:bool,lines:list(obj({type:z.enum(['order','refund']),amount:money,orderId:id.nullable(),shopName:nullable,
      deliveredAt:maybeTime,reason:nullable}))}),{errors:[404]});
route('get /admin/seller-bills/reconciliation','Check that every seller bill adds up and nothing eligible was missed',finance,
  obj({now:time,cutoff:time,ok:bool,checks:list(obj({name:str,problems:n})),totals:list(obj({status:payoutStatus,bills:n,net:money}))}),
  {note:'Read only. ok is true only when every check reports zero problems.'});
route('post /admin/seller-bills/{id}/pay','Record a bank payment for a seller bill, once',finance,
  obj({status:z.literal('paid'),net:money,reference:str,repeated:bool}),{body:payBody,errors:[404,409],example:{expectedNet:'100',reference:'UTR123456789'},
  note:'Fresh verification required. Pay through the bank first. The amount must match the bill, the seller needs a verified payout account, and a reference can be used only once. Repeating the same reference is safe.'});
route('post /admin/seller-bills/{id}/fail','Mark an unpaid bill as failed; it stays due and can be paid again',finance,
  obj({status:z.literal('failed'),net:money,reason:str}),{body:failBody,errors:[404,409],note:'Fresh verification required.'});
route('post /admin/seller-bills/run','Create bills for the latest closed cut-off; repeating it creates nothing twice',finance,
  obj({cutoff:time,due:time,created:n,failed:n}),{note:'Fresh verification required. The scheduler does this automatically; this is for catching up.'});
import {prepareBatch,decision as settlementDecision} from '../src/routes/settlements.js';
const summary={driverId:id,cutoff:time,due:time,gross:money,deductions:money,net:money};
route('get /admin/driver-settlements','Review driver earnings and simulated batches',finance,obj({
 enabled:bool,now:time,pending:list(obj({...summary,count:n,fingerprint:str,destinationVerified:bool,payable:bool})),batches:list(obj({...summary,id,status:payoutStatus,reference:nullable,reason:nullable,paidAt:maybeTime,overdue:bool,destinationVerified:bool,payable:bool}))
}));
route('post /admin/driver-settlements','Prepare a simulated driver batch',finance,obj({id,status:str,net:money}),{body:prepareBatch,note:'Fresh admin verification and verified active fictional destination required. Mock only.'});
route('post /admin/driver-settlements/{id}/decision','Simulate payment, failure or retry',finance,obj({id,status:str,net:money,reason:nullable}),{body:settlementDecision,note:'Fresh admin verification required. Pay rechecks the active fictional destination. No money moves.'});


import * as manual from '../src/routes/manual-driver-payouts.js';
const manualDestination=obj({id,driverId:id,kind:z.enum(['bank','upi']),last4:str,verifiedAt:maybeTime,active:bool});
const manualState=z.enum(['ready','failed','paid','cancelled','transfer_pending']);
const manualResult=obj({id,status:manualState,net:money,destinationId:id,reference:nullable,repeated:bool,evidenceReference:str.optional(),reason:str.optional()});
route('get /driver/payout-destination','Read masked destination and unpaid balance',driverSession,obj({enabled:bool,destination:manualDestination.nullable(),available:money,minimum:money,thresholdReached:bool}));
route('put /driver/payout-destination','Submit encrypted payout destination for manual finance verification',driverSession,obj({id,kind:z.enum(['bank','upi'])}),{body:manual.driverDestination,example:{previous:null,kind:'bank',holderName:'Test Driver',accountNumber:'000000123456',ifsc:'TEST0000000'},errors:[403,409]});
route('get /admin/driver-payout-destinations','List active masked payout destinations',finance,list(manualDestination),{query:manual.destinationPage,errors:[403]});
route('get /admin/driver-payout-destinations/{id}/details','Retrieve active destination for fresh Finance review, audited',finance,obj({id,kind:z.enum(['bank','upi']),holderName:str,accountNumber:nullable,upiId:nullable,ifsc:nullable}),{errors:[403,404]});
route('post /admin/driver-payout-destinations/{id}/decision','Verify ownership manually or reject a destination',finance,obj({id,status:z.enum(['verified','rejected']),reason:str}),{body:manual.destinationDecision,example:{action:'verify',method:'bank_evidence',reference:'EVIDENCE001',confirmedOwner:true,reason:'Ownership checked externally'},errors:[403,404,409]});
route('get /admin/driver-payouts','Review real driver settlement eligibility and prepared statements',finance,obj({enabled:bool,now:time,minimum:money,pending:list(obj({...summary,count:n,destinationId:id.nullable(),legacy:bool,blocked:bool,eligible:bool})),batches:list(obj({...summary,id,destinationId:id,status:manualState,attempts:n,transferStartedAt:maybeTime,reference:nullable,paidAt:maybeTime,reason:nullable,overdue:bool}))}),{query:manual.statementPage});
route('post /admin/driver-payouts/run','Prepare eligible daily driver statements; no transfer',finance,obj({created:n,failed:n}),{errors:[403],note:'Automatically scheduled when enabled; fresh Finance can catch up. Eligible net must meet the configured minimum, with an active verified destination and no unresolved/legacy batch.'});
route('post /admin/driver-payouts/{id}/decision','Reserve, record, fail, retry, cancel or rebind a manual payout',finance,manualResult,{body:manual.payoutDecision,example:{action:'begin',expectedNet:'80000',destinationId:'a6489a7d-f855-4a2f-8552-98fd347b7341'},errors:[403,404,409],note:'Fresh verification and matching statement required. Begin only reserves; pay records an independently completed transfer. No provider calls.'});
route('get /admin/driver-payouts/reconciliation','Check internal driver statement and ledger integrity',finance,obj({ok:bool,checks:obj({statement:n,ledger:n,destination:n}),legacy:n,wrongKind:n,cancelledMismatches:n,transferPending:n,unbatched:obj({count:n,net:money}),batches:n}),{note:'No bank API: this is internal reconciliation, not independent confirmation of bank transfers.'});


import * as offboarding from '../src/routes/driver-offboarding.js';
const offboardingState=z.enum(['requested','approved','rejected','withdrawn','closed']);
const offboardingBalance=obj({activeTrips:n,openProblems:n,openPenalties:n,pendingReturns:n,legacy:n,unpaidBatches:n,unbatchedCount:n,unbatchedNet:money});
const offboardingRow={id,driverId:id,status:offboardingState,requestReason:str,requestedAt:time,decidedAt:maybeTime,decidedBy:id.nullable(),decisionReason:nullable,closedAt:maybeTime,closedBy:id.nullable(),closeReason:nullable};
const offboardingResult=obj({id,status:offboardingState,reason:str});
route('get /driver/offboarding','Read your own driver closure request and settlement balance',device,obj({profileStatus:str,latest:obj(offboardingRow).nullable(),balance:offboardingBalance,statements:list(obj({id,status:manualState,net:money,reference:nullable,paidAt:maybeTime,offboardingRequestId:id.nullable()}))}),{errors:[404],note:'Also accessible via the retained customer account after driver profile closure. No destination details.'});
route('post /driver/offboarding','Request closure and stop new assignments',device,offboardingResult,{body:offboarding.offboardingRequest,errors:[404,409],note:'Existing deliveries continue. Does not delete the customer account or approve a financial transfer.'});
route('post /driver/offboarding/{id}/withdraw','Withdraw your own unreviewed request',device,offboardingResult,{body:offboarding.offboardingRequest,errors:[404,409]});
route('get /admin/driver-offboarding','Review driver closure requests and unpaid balance', 'Operations, Finance or Super Admin',list(obj({...offboardingRow,balance:offboardingBalance})),{query:page});
route('post /admin/driver-offboarding/{id}/decision','Approve or reject an operational closure request',ops,offboardingResult,{body:offboarding.offboardingDecision,errors:[403,404,409],note:'Fresh Operations verification required; approval blocks until trips, problems, penalties and pending returns are resolved.'});
route('post /admin/driver-offboarding/{id}/final-payout','Prepare a final manual statement for an approved closure',finance,obj({id,status:z.literal('ready'),net:money,destinationId:id,offboardingRequestId:id,reason:str}),{body:manual.finalDriverPayout,errors:[403,404,409],note:'Fresh Finance approval, exact positive balance and verified destination. Explicit below-minimum exception; no transfer is initiated.'});
route('post /admin/driver-offboarding/{id}/close','Close driver profile after all statements reconcile',finance,obj({id,status:z.literal('closed'),reason:str,unbatchedNet:money,unbatchedCount:n}),{body:manual.closeDriverOffboarding,errors:[403,404,409],note:'Fresh Finance approval, zero unbatched net, no active work or unresolved payouts; customer account and history retained.'});

import * as verification from '../src/routes/verification.js';
const application=obj({id,name:nullable,emailVerified:bool,status:str,vehicle:str,registration:nullable,motor:bool,version:id,state:str,note:nullable,rating:nullable,ratings:n,completed:n,cancellations:n,
 documents:list(obj({id,type:str,expiry:nullable,verified:bool,alert:nullable}))});
const demoDestination=obj({id,driverId:id,kind:str,last4:str,verifiedAt:maybeTime,reference:nullable,failed:bool});
route('get /driver/verification','Read local verification, alerts and simulated destination',driverSession,obj({profile:application,payout:demoDestination.nullable()}));
route('put /driver/verification','Submit a complete set of fictional JPEG samples',driverSession,ok,{body:verification.packet,example:{version:'a6489a7d-f855-4a2f-8552-98fd347b7341',vehicleNumber:'',documents:['photo','id_proof'].map(type=>({type,image:'/9j/'+ 'A'.repeat(128)+'/9k=',expiry:null}))},note:'Local mock only. Never use actual identity documents. A replacement requires a new review.'});
route('put /driver/demo-destination','Generate a simulated bank or UPI destination',driverSession,ok,{body:verification.destination});
route('get /admin/driver-reviews','Review driver applications and performance',ops,list(application),{query:verification.queueFilter});
route('get /admin/driver-documents/{id}','Inspect a fictional sample with fresh verification',ops,obj({image:str}));
route('post /admin/driver-reviews/{id}/decision','Review, suspend or reactivate a local driver',ops,ok,{body:verification.review});
route('get /admin/demo-destinations','Review simulated payout destinations',finance,list(demoDestination),{query:page});
route('post /admin/demo-destinations/{id}/test','Simulate a ₹1 verification result without sending funds',finance,ok,{body:verification.testResult});

route('get /admin/dispatch/{id}/drivers', 'List eligible drivers after escalation', ops,
  list(obj({ id, name: nullable, metres: n })));
route('post /admin/dispatch/{id}/assign', 'Assign an escalated trip to an available driver', ops,
  obj({ id, driverId: id }), { body: obj({ driverId: id }).strict() });

const allowance = obj({driverId:id,cap:n,used:n,resetsAt:str});
route('get /admin/dispatch/{id}/emergency-release','Check pre-pickup eligibility and verified exemptions',ops,allowance);
route('post /admin/dispatch/{id}/emergency-release','Release before pickup with an explicit audited decision',ops,
  obj({id,driverId:id,reason:str,verified:bool,decision:z.enum(['exempt','override','standard']),overrideReason:str.optional(),before:allowance,counted:bool}),
  {body:releaseBody});

const problemStatus = z.enum(['open','resolved','dismissed']);
route('post /driver/trips/{id}/problems','Report a problem on an assigned or active trip; this never releases the driver',driverSession,
  obj({id,status:problemStatus,urgent:bool,createdAt:time}),{body:problemBody,errors:[404,409]});
route('get /driver/trips/{id}/problems','List this driver\'s problem reports for the trip',driverSession,
  obj({reports:list(obj({id,category:z.enum(problemCategories),note:nullable,urgent:bool,status:problemStatus,createdAt:time,resolvedAt:maybeTime}))}));
route('get /admin/problem-reports','Review driver problem reports, urgent first',ops,
  obj({reports:list(obj({id,tripId:id,driverId:id,orderId:id.nullable(),tripStatus:str,category:z.enum(problemCategories),note:nullable,urgent:bool,status:problemStatus,createdAt:time}))}),
  {query:reportsQuery});
route('post /admin/problem-reports/{id}/resolve','Resolve or dismiss a report with an audited note',ops,
  obj({id,status:z.enum(['resolved','dismissed']),note:str}),{body:resolveBody,errors:[409]});
route('post /auth/recovery/request','Start a forgotten-password case',guest,obj({code:str,expiresAt:time}),
  {body:accountRecovery.recoveryRequestBody,example:{phone:'+919876541221',scope:'customer'},errors:[429],
  note:'The same answer for every number. Send NIJO RECOVER and the code on WhatsApp from the registered number.'});
route('post /auth/recovery/reset','Reset a credential with a one-time code',guest,ok,
  {body:accountRecovery.recoveryResetBody,example:{resetToken:'A'.repeat(43),newPassword:'Example-Passw0rd-phrase!'},errors:[400,409,429],
  note:'In PIN mode ordinary customers must supply four digits in newPassword. Active sellers and drivers use passwords even for their customer accounts. Replaces the previous credential and revokes sessions for this role only.'});
route('get /admin/recovery/cases','Open recovery cases',support,list(obj({id,scope:str,phone:str,fullName:str.nullable(),status:str,attempts:n,createdAt:time,expiresAt:time,verifiedBy:id.nullable()})),{query:page});
route('post /admin/recovery/cases/{id}/verify','Match the WhatsApp sender and code',support,ok,
  {body:accountRecovery.recoveryVerifyBody,example:{senderPhone:'+919876541221',code:'7K3M-9QXA-2HNP-5TBC'},errors:[409],note:needsFresh});
route('post /admin/recovery/cases/{id}/authorize','Issue the one-time reset code',ops,obj({resetToken:str,expiresAt:time}),
  {errors:[409],note:needsFresh+' Sellers and drivers need a different administrator from the verifier.'});
route('post /admin/recovery/cases/{id}/reject','Reject a recovery case',support,ok,{body:accountRecovery.recoveryRejectBody,errors:[409],note:needsFresh});
route('post /admin/customer-logins','Issue a one-time code for a seller or driver to add a customer login',ops,obj({code:str,expiresAt:time}),
  {body:customerAuth.customerLoginIssueBody,example:{phone:'+919876541221',requestedFromThisNumber:true},errors:[403,404,409],note:needsFresh});
route('post /auth/customer/activate','Use a one-time code to set a customer password and PIN',guest,customerSession,
  {body:customerAuth.customerActivateBody,example:{code:'7K3M-9QXA-2HNP-5TBC',password:'Example-Passw0rd-phrase!',pin:'4286',deviceId:'example-device-id'},errors:[400,401,429]});
route('post /auth/customer/pin/register','Create a PIN-only customer account',guest,customerSession,
  {body:customerAuth.customerPinRegisterBody,example:{phone:'+919876541221',confirmPhone:'+919876541221',fullName:'Example',pin:'4286',deviceId:'example-device-id'},created:true,errors:[400,404,409,429],note:'Only when PIN-only mode is on.'});
route('post /auth/customer/pin/login','Sign in with mobile number and PIN',guest,customerSession,
  {body:customerAuth.customerPinLoginBody,example:{phone:'+919876541221',pin:'4286',deviceId:'example-device-id'},errors:[400,401,404,429],note:'Only when PIN-only mode is on.'});
