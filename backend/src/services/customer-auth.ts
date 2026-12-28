import { GuessGuard, type GuessLimits, DEFAULT_GUESS_LIMITS } from './guess-guard.js';
import { passwordProblem, PASSWORD_MESSAGE } from '../security/password-policy.js';
import type { Pool, PoolClient } from 'pg';
import { HttpError, RateLimitError, UnauthorizedError } from '../errors.js';
import { generateNumericOtp, generateOpaqueToken, hmacSha256Hex, safeEqualHex } from './crypto.js';
import { hashCredential, validatePin, verifyCredential, verifyDummyCredential } from './credentials.js';
import { transaction } from './dispatch.js';
import type { SettingsService } from './settings.js';
import { newActivationCode, normalizeActivationCode } from './onboarding.js';

const CODE_MS = 48 * 3_600_000;
const badCode = () => new UnauthorizedError('Invalid or expired activation code');
// A seller or driver with an active role. They already have a user row, so sign-up refuses them.
const WORKER = `SELECT u.id,u.phone,u.full_name,u.phone_verified_at FROM users u WHERE u.is_active AND u.deleted_at IS NULL
  AND EXISTS(SELECT 1 FROM operator_role_grants g WHERE g.user_id=u.id AND g.status='active')`;
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;
const CHALLENGE_MS = 24 * 60 * 60_000;
const PASSWORD_IDLE_MS = 5 * 60_000;
interface PasswordAttempt {failures:number;nextAt:number;until:number;inFlight:boolean}
interface Customer {
  id: string; phone: string; full_name: string | null; phone_verified_at: Date | null;
}
interface Account extends Customer {
  password_hash: string;
}
interface Trusted extends Customer {
  session_id: string; device_id_hash: string; expires_at: Date; pin_hash: string;
  pin_failures: number;
}
export interface CustomerLogin {
  token: string; expiresAt: string; deviceToken: string | null;
  user: { id: string; phone: string; fullName: string | null; phoneVerified: boolean };
}
type Outcome = CustomerLogin | HttpError;
const denied = () => new UnauthorizedError('Invalid customer credentials');
function unwrap(result: Outcome): CustomerLogin {
  if (result instanceof HttpError) throw result;
  return result;
}
function userView(u: Customer) {
  return { id: u.id, phone: u.phone, fullName: u.full_name, phoneVerified: u.phone_verified_at !== null };
}
function passwordPolicy(password: string, phone: string) {
  if (passwordProblem(password, phone)) throw new HttpError(400, PASSWORD_MESSAGE);
}
function pinPolicy(pin: string) {
  validatePin(pin, 4, 4);
  if (/^(\d{2})\1$/.test(pin)) throw new HttpError(400, 'Choose a less predictable PIN.');
}
export class CustomerAuthService {
  // Bounded pilot-instance guard for public requests, including unknown numbers.
  // Password delay buckets are per declared device and phone; only PIN failures are persistent.
  private readonly limits = new Map<string, { count: number; until: number }>();
  private readonly passwordAttempts = new Map<string,PasswordAttempt>();
  private activeHashes=0;
  private activePasswordChecks=0;
  private readonly guess: GuessGuard;
  constructor(private readonly pool: Pool, private readonly settings: SettingsService,
    private readonly pepper: string, private readonly clock: () => number, guessLimits: GuessLimits = DEFAULT_GUESS_LIMITS) {
    this.guess = new GuessGuard(clock, guessLimits);
  }
  private guessKey(phone: string) { return hmacSha256Hex(this.pepper, 'customer-guess:' + phone); }
  /** A device is known only if it already signed in to this account AND holds the saved device secret. */
  private async knownDevice(userId: string, deviceId: string, deviceToken: string | undefined) {
    if (!deviceToken) return false;
    return (await this.pool.query(`SELECT 1 FROM device_sessions ds JOIN customer_auth_devices cd ON cd.session_id=ds.id
      WHERE ds.user_id=$1 AND ds.device_id_hash=$2 AND cd.device_key_hash=$3
      AND ds.audience='customer' AND ds.revoked_at IS NULL`,
      [userId, this.deviceId(deviceId), this.deviceKey(deviceToken)])).rowCount! > 0;
  }
  /** One audit row per phone (hashed) per IST day when the daily guessing limit is reached. */
  private async auditGuessBlock(key: string) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['guess-audit:' + key]);
      const istDay = new Date(this.clock() + 19_800_000).toISOString().slice(0, 10);
      const seen = await c.query(`SELECT 1 FROM audit_logs WHERE entity_type='customer_guess_block' AND entity_id=$1
        AND after_data->>'istDay'=$2`, [key, istDay]);
      if (!seen.rowCount) await c.query(`INSERT INTO audit_logs(actor_id,entity_type,entity_id,action,after_data)
        VALUES(NULL,'customer_guess_block',$1,'auth.guess_limit_reached',$2)`, [key, { istDay }]);
      await c.query('COMMIT');
    } catch { await c.query('ROLLBACK').catch(() => undefined); } finally { c.release(); }
  }
  /** Administrator action: forget the unknown-device failure counters for one phone. */
  clearGuessLimit(phone: string) { return this.guess.clear(this.guessKey(phone)); }
  guessLimitKey(phone: string) { return this.guessKey(phone); }
  private rate(scope: string, key: string, count: number, windowMs: number) {
    const now = this.clock(), digest = hmacSha256Hex(this.pepper, scope + ':' + key);
    let b = this.limits.get(digest);
    if (!b || b.until <= now) {
      if (this.limits.size >= 10_000) {
        for (const [k, v] of this.limits) if (v.until <= now) this.limits.delete(k);
        if (this.limits.size >= 10_000) throw new RateLimitError(60);
      }
      b = { count: 0, until: now + windowMs };
      this.limits.set(digest, b);
    }
    if (b.count >= count) throw new RateLimitError(Math.ceil((b.until - now) / 1000));
    b.count++;
  }
  private beginPasswordAttempt(phone:string,deviceId:string) {
    const now=this.clock();
    const key=hmacSha256Hex(this.pepper,'customer-password-attempt:'+phone+':'+this.deviceId(deviceId));
    let bucket=this.passwordAttempts.get(key);
    if (bucket && !bucket.inFlight && bucket.until<=now) {
      this.passwordAttempts.delete(key);
      bucket=undefined;
    }
    if (!bucket) {
      if (this.passwordAttempts.size>=10_000) {
        for (const [k,v] of this.passwordAttempts) if (!v.inFlight && v.until<=now) this.passwordAttempts.delete(k);
        if (this.passwordAttempts.size>=10_000) throw new RateLimitError(60);
      }
      bucket={failures:0,nextAt:0,until:now+PASSWORD_IDLE_MS,inFlight:false};
      this.passwordAttempts.set(key,bucket);
    }
    if (bucket.inFlight) throw new RateLimitError(1);
    if (bucket.nextAt>now) throw new RateLimitError((bucket.nextAt-now)/1000);
    bucket.inFlight=true;
    return {key,bucket};
  }
  private passwordFailure(bucket:PasswordAttempt) {
    const now=this.clock();
    bucket.failures=Math.min(bucket.failures+1,5);
    bucket.nextAt=now+1000*2**(bucket.failures-1);
    bucket.until=now+PASSWORD_IDLE_MS;
  }
  // Fail fast, without building an unbounded queue of expensive hashes.
  // New credential writes and untrusted password verification use separate budgets;
  // trusted PIN verification does not consume either budget.
  private async withHashSlot<T>(work:()=>Promise<T>):Promise<T> {
    if (this.activeHashes>=2) throw new RateLimitError(1);
    this.activeHashes++;
    try { return await work(); } finally { this.activeHashes--; }
  }
  private async withPasswordCheck<T>(work:()=>Promise<T>):Promise<T> {
    if (this.activePasswordChecks>=2) throw new RateLimitError(1);
    this.activePasswordChecks++;
    try { return await work(); } finally { this.activePasswordChecks--; }
  }
  private deviceId(id: string) { return hmacSha256Hex(this.pepper, 'customer-device:' + id); }
  private deviceKey(token: string) { return hmacSha256Hex(this.pepper, 'customer-key:' + token); }
  private pinSecret(hash: string, pin: string) { return hmacSha256Hex(this.pepper, 'customer-pin:' + hash + ':' + pin); }
  private async phoneLock(c: PoolClient, phone: string) {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [phone]);
  }
  private async issue(c: PoolClient, u: Customer, deviceId: string, pin: string | undefined, expires: Date): Promise<CustomerLogin> {
    const token = generateOpaqueToken(), deviceToken = pin ? generateOpaqueToken() : null;
    const deviceHash = this.deviceId(deviceId);
    const pinHash = pin ? await hashCredential(this.pinSecret(deviceHash, pin)) : null;
    const session = (await c.query<{id:string}>(`INSERT INTO device_sessions
      (user_id,device_id_hash,refresh_hash,last_seen_at,expires_at)
      VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(user_id,audience,device_id_hash) DO UPDATE SET refresh_hash=excluded.refresh_hash,
      last_seen_at=excluded.last_seen_at,expires_at=excluded.expires_at,revoked_at=NULL,password_login_at=NULL,
      pin_failed_count=0,pin_locked_until=NULL RETURNING id`,
      [u.id,deviceHash,hmacSha256Hex(this.pepper,token),new Date(this.clock()),expires])).rows[0]!;
    await c.query(`INSERT INTO customer_auth_devices(session_id,device_key_hash,pin_hash)
      VALUES($1,$2,$3) ON CONFLICT(session_id) DO UPDATE SET
      device_key_hash=excluded.device_key_hash,pin_hash=excluded.pin_hash,pin_failures=0`,
      [session.id,deviceToken ? this.deviceKey(deviceToken) : null,pinHash]);
    // Bound simultaneous active customer sessions, without touching driver/legacy sessions.
    await c.query(`UPDATE device_sessions SET revoked_at=$2 WHERE id IN (
      SELECT ds.id FROM device_sessions ds JOIN customer_auth_devices cd ON cd.session_id=ds.id
      WHERE ds.user_id=$1 AND ds.id<>$3 AND ds.revoked_at IS NULL
      ORDER BY ds.last_seen_at DESC,ds.id OFFSET 9)`,[u.id,new Date(this.clock()),session.id]);
    return {token,expiresAt:expires.toISOString(),deviceToken,user:userView(u)};
  }
  /** Administrator action, after the person asked from their own verified number. A new code replaces the old one. */
  async issueCustomerLogin(actor: string, phone: string) {
    const code = newActivationCode(), expires = new Date(this.clock() + CODE_MS), now = new Date(this.clock());
    await transaction(this.pool, async c => {
      await this.phoneLock(c, phone);
      const u = (await c.query<Customer>(WORKER + ' AND u.phone=$1 FOR UPDATE OF u', [phone])).rows[0];
      if (!u) throw new HttpError(404, 'No active seller or driver has this number.');
      if (u.id === actor) throw new HttpError(403, 'You cannot issue a code for your own account');
      if ((await c.query('SELECT 1 FROM customer_auth_accounts WHERE user_id=$1', [u.id])).rowCount)
        throw new HttpError(409, 'This person already has a customer login.');
      await c.query('UPDATE customer_login_codes SET revoked_at=$2 WHERE user_id=$1 AND consumed_at IS NULL AND revoked_at IS NULL', [u.id, now]);
      await c.query('INSERT INTO customer_login_codes(user_id,code_hash,issued_by,created_at,expires_at) VALUES($1,$2,$3,$4,$5)',
        [u.id, this.codeHash(code), actor, now, expires]);
      await c.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,after_data)
        VALUES($1,'admin.customer_login.issue','user',$2,$3)`, [actor, u.id, { expiresAt: expires.toISOString() }]);
    });
    return { code, expiresAt: expires.toISOString() };
  }
  private codeHash(code: string) { return hmacSha256Hex(this.pepper, 'customer-login-code:' + normalizeActivationCode(code)); }
  /** The code alone chooses the account. Only customer credentials are created. */
  async activateCustomerLogin(input: {code:string; password:string; pin:string; deviceId:string}, ip: string) {
    this.rate('customer-activate', ip, 20, 600_000);
    const hash = this.codeHash(input.code);
    const find = async (c: Pool | PoolClient) => (await c.query<Customer>(WORKER + ` AND u.id=(SELECT user_id FROM customer_login_codes
      WHERE code_hash=$1 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at>$2)`, [hash, new Date(this.clock())])).rows[0];
    const early = await find(this.pool);
    if (!early) throw badCode();
    // A weak password or PIN is refused without using up the code.
    passwordPolicy(input.password, early.phone); pinPolicy(input.pin);
    return this.withHashSlot(async () => {
      const passwordHash = await hashCredential(input.password);
      const { sessionDays } = await this.settings.getOtpPolicy();
      return transaction(this.pool, async c => {
        await this.phoneLock(c, early.phone);
        await c.query('SELECT 1 FROM users WHERE id=$1 FOR UPDATE', [early.id]);
        const u = await find(c);
        if (!u) throw badCode();
        const made = await c.query('INSERT INTO customer_auth_accounts(user_id,password_hash) VALUES($1,$2) ON CONFLICT(user_id) DO NOTHING', [u.id, passwordHash]);
        if (!made.rowCount) throw badCode();
        const now = new Date(this.clock());
        await c.query('UPDATE customer_login_codes SET consumed_at=$2 WHERE code_hash=$1', [hash, now]);
        // The administrator confirmed this number before issuing the code.
        const verified = (await c.query<Customer>(`UPDATE users SET phone_verified_at=coalesce(phone_verified_at,$2) WHERE id=$1
          RETURNING id,phone,full_name,phone_verified_at`, [u.id, now])).rows[0]!;
        await c.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,after_data)
          VALUES(NULL,'customer_login.activated','user',$1,$2)`, [u.id, {}]);
        return this.issue(c, verified, input.deviceId, input.pin, new Date(this.clock() + sessionDays * 86_400_000));
      });
    });
  }
  async register(input: {phone:string; confirmPhone:string; fullName:string; password:string; pin:string; deviceId:string}, ip:string) {
    if (input.phone !== input.confirmPhone) throw new HttpError(400,'Mobile numbers do not match.');
    this.rate('register-ip',ip,30,3_600_000);
    this.rate('register-phone',input.phone,5,3_600_000);
    passwordPolicy(input.password,input.phone); pinPolicy(input.pin);
    const conflict=()=>new HttpError(409,'Unable to create account. Try existing sign-in or contact support.');
    // A registered phone (including a legacy or inactive user) is rejected cheaply.
    if ((await this.pool.query('SELECT 1 FROM users WHERE phone=$1',[input.phone])).rowCount) throw conflict();
    return this.withHashSlot(async()=>{
      const {sessionDays} = await this.settings.getOtpPolicy();
      return transaction(this.pool,async c=>{
        await this.phoneLock(c,input.phone);
        const u=(await c.query<Customer>(`INSERT INTO users(phone,full_name) VALUES($1,$2)
          ON CONFLICT(phone) DO NOTHING RETURNING id,phone,full_name,phone_verified_at`,[input.phone,input.fullName])).rows[0];
        // The atomic insert is a second check: simultaneous signups cannot waste hashes
        // or overwrite another customer after the initial lookup.
        if (!u) throw conflict();
        const hash=await hashCredential(input.password);
        await c.query('INSERT INTO customer_auth_accounts(user_id,password_hash) VALUES($1,$2)',[u.id,hash]);
        return this.issue(c,u,input.deviceId,input.pin,new Date(this.clock()+sessionDays*86_400_000));
      });
    });
  }
  // PIN-only mode: the 4-digit PIN is the account secret. It is peppered before hashing.
  private accountPin(phone:string,pin:string) { return hmacSha256Hex(this.pepper,'customer-account-pin:'+phone+':'+pin); }
  hashAccountPin(phone:string,pin:string) { pinPolicy(pin); return hashCredential(this.accountPin(phone,pin)); }
  async registerPin(input:{phone:string;confirmPhone:string;fullName:string;pin:string;deviceId:string}, ip:string) {
    if (input.phone !== input.confirmPhone) throw new HttpError(400,'Mobile numbers do not match.');
    this.rate('register-ip',ip,30,3_600_000);
    this.rate('register-phone',input.phone,5,3_600_000);
    pinPolicy(input.pin);
    const conflict=()=>new HttpError(409,'Unable to create account. Try existing sign-in or contact support.');
    if ((await this.pool.query('SELECT 1 FROM users WHERE phone=$1',[input.phone])).rowCount) throw conflict();
    return this.withHashSlot(async()=>{
      const {sessionDays} = await this.settings.getOtpPolicy();
      return transaction(this.pool,async c=>{
        await this.phoneLock(c,input.phone);
        const u=(await c.query<Customer>(`INSERT INTO users(phone,full_name) VALUES($1,$2)
          ON CONFLICT(phone) DO NOTHING RETURNING id,phone,full_name,phone_verified_at`,[input.phone,input.fullName])).rows[0];
        if (!u) throw conflict();
        await c.query('INSERT INTO customer_auth_accounts(user_id,pin_hash) VALUES($1,$2)',[u.id,await this.hashAccountPin(input.phone,input.pin)]);
        return this.issue(c,u,input.deviceId,input.pin,new Date(this.clock()+sessionDays*86_400_000));
      });
    });
  }
  // Works on any device. Wrong PINs are counted on the account: 15 minutes after 5, a day from 10 on.
  async loginAccountPin(input:{phone:string;pin:string;deviceId:string}, ip:string) {
    this.rate('account-pin',ip,30,600_000);
    pinPolicy(input.pin);
    const {sessionDays} = await this.settings.getOtpPolicy();
    return this.withHashSlot(async()=>unwrap(await transaction<Outcome>(this.pool,async c=>{
      await this.phoneLock(c,input.phone);
      const u=(await c.query<Customer & {pin_hash:string;failed_logins:number;locked_until:Date|null}>(`SELECT u.id,u.phone,u.full_name,
        u.phone_verified_at,a.pin_hash,a.failed_logins,a.locked_until FROM users u JOIN customer_auth_accounts a ON a.user_id=u.id
        WHERE u.phone=$1 AND u.is_active AND u.deleted_at IS NULL AND a.pin_hash IS NOT NULL FOR UPDATE OF a,u`,[input.phone])).rows[0];
      if (!u) {await verifyDummyCredential(input.pin);return denied();}
      if (u.locked_until && +u.locked_until>this.clock()) return new RateLimitError(Math.ceil((+u.locked_until-this.clock())/1000));
      if (!await verifyCredential(u.pin_hash,this.accountPin(u.phone,input.pin))) {
        const n=u.failed_logins+1;
        const wait=n>=10 ? 86_400_000 : n%5===0 ? LOCK_MS : 0;
        await c.query('UPDATE customer_auth_accounts SET failed_logins=$2,locked_until=$3 WHERE user_id=$1',
          [u.id,n,wait ? new Date(this.clock()+wait) : null]);
        return denied();
      }
      await c.query('UPDATE customer_auth_accounts SET failed_logins=0,locked_until=NULL WHERE user_id=$1',[u.id]);
      return this.issue(c,u,input.deviceId,input.pin,new Date(this.clock()+sessionDays*86_400_000));
    })));
  }
  async login(input:{phone:string;password:string;deviceId:string;pin?:string|undefined;deviceToken?:string|undefined}) {
    if (input.pin) pinPolicy(input.pin);
    const {key,bucket}=this.beginPasswordAttempt(input.phone,input.deviceId);
    try {
      // Do not hold a phone/row lock during untrusted password verification.
      // Wrong password traffic must not serialize the legitimate device's PIN sign-in.
      const u=(await this.pool.query<Account>(`SELECT u.id,u.phone,u.full_name,u.phone_verified_at,a.password_hash
        FROM users u JOIN customer_auth_accounts a ON a.user_id=u.id
        WHERE u.phone=$1 AND u.is_active AND u.deleted_at IS NULL AND a.password_hash IS NOT NULL`,[input.phone])).rows[0];
      // Known devices (earlier sign-in + saved device secret) are never slowed by guessing against the account.
      const known=u ? await this.knownDevice(u.id,input.deviceId,input.deviceToken) : false;
      const gkey=this.guessKey(input.phone);
      if (!known) this.guess.check(gkey);
      const valid=await this.withPasswordCheck(async()=>{
        if (!u) { await verifyDummyCredential(input.password); return false; }
        return verifyCredential(u.password_hash,input.password);
      });
      if (!u || !valid) {
        this.passwordFailure(bucket);
        if (!known && this.guess.failure(gkey)) void this.auditGuessBlock(gkey);
        throw denied();
      }
      const {sessionDays}=await this.settings.getOtpPolicy();
      const signIn=()=>transaction(this.pool,async c=>{
        await this.phoneLock(c,input.phone);
        const current=(await c.query<Account>(`SELECT u.id,u.phone,u.full_name,u.phone_verified_at,a.password_hash
          FROM users u JOIN customer_auth_accounts a ON a.user_id=u.id
          WHERE u.id=$1 AND u.phone=$2 AND u.is_active AND u.deleted_at IS NULL FOR UPDATE OF a,u`,[u.id,input.phone])).rows[0];
        if (!current || current.password_hash!==u.password_hash) throw denied();
        return this.issue(c,current,input.deviceId,input.pin,new Date(this.clock()+sessionDays*86_400_000));
      });
      const result=input.pin ? await this.withHashSlot(signIn) : await signIn();
      this.passwordAttempts.delete(key);
      return result;
    } finally {
      bucket.inFlight=false;
      if (bucket.failures===0 && this.passwordAttempts.get(key)===bucket) this.passwordAttempts.delete(key);
    }
  }
  async loginPin(input:{deviceToken:string;pin:string}) {
    const key=this.deviceKey(input.deviceToken);
    this.rate('pin-key',key,10,LOCK_MS);
    return unwrap(await transaction<Outcome>(this.pool,async c=>{
      // Serialize with password sign-in before locking a session and its device.
      // Re-read the device key after taking the lock: a concurrent login can rotate it.
      const owner=(await c.query<{phone:string}>(`SELECT u.phone FROM customer_auth_devices cd
        JOIN device_sessions ds ON ds.id=cd.session_id JOIN users u ON u.id=ds.user_id
        WHERE cd.device_key_hash=$1`,[key])).rows[0];
      if (!owner) {await verifyDummyCredential(input.pin);return denied();}
      await this.phoneLock(c,owner.phone);
      // The unguessable device token, not the public device ID or phone, is required.
      const d=(await c.query<Trusted>(`SELECT u.id,u.phone,u.full_name,u.phone_verified_at,ds.id AS session_id,
        ds.device_id_hash,ds.expires_at,cd.pin_hash,cd.pin_failures
        FROM customer_auth_devices cd JOIN device_sessions ds ON ds.id=cd.session_id
        JOIN users u ON u.id=ds.user_id JOIN customer_auth_accounts a ON a.user_id=u.id
        WHERE cd.device_key_hash=$1 AND ds.audience='customer' AND ds.revoked_at IS NULL AND ds.expires_at>$2
        AND u.is_active AND u.deleted_at IS NULL FOR UPDATE OF cd,ds`,[key,new Date(this.clock())])).rows[0];
      if (!d || d.pin_failures>=MAX_FAILURES) {await verifyDummyCredential(input.pin);return denied();}
      if (!await verifyCredential(d.pin_hash,this.pinSecret(d.device_id_hash,input.pin))) {
        await c.query('UPDATE customer_auth_devices SET pin_failures=pin_failures+1 WHERE session_id=$1',[d.session_id]);
        return d.pin_failures+1>=MAX_FAILURES?new RateLimitError(LOCK_MS/1000):denied();
      }
      const token=generateOpaqueToken(),deviceToken=generateOpaqueToken();
      await c.query('UPDATE device_sessions SET refresh_hash=$2,last_seen_at=$3 WHERE id=$1',
        [d.session_id,hmacSha256Hex(this.pepper,token),new Date(this.clock())]);
      await c.query('UPDATE customer_auth_devices SET device_key_hash=$2,pin_failures=0 WHERE session_id=$1',
        [d.session_id,this.deviceKey(deviceToken)]);
      return {token,deviceToken,expiresAt:new Date(d.expires_at).toISOString(),user:userView(d)};
    }));
  }
  async status(userId:string) {
    const u=(await this.pool.query<Customer>('SELECT id,phone,full_name,phone_verified_at FROM users WHERE id=$1',[userId])).rows[0];
    if (!u) throw denied();
    return userView(u);
  }
  async challenge(userId:string) {
    return transaction(this.pool,async c=>{
      const u=(await c.query<Customer>(`SELECT u.id,u.phone,u.full_name,u.phone_verified_at
        FROM users u JOIN customer_auth_accounts a ON a.user_id=u.id
        WHERE u.id=$1 AND u.is_active AND u.deleted_at IS NULL FOR UPDATE OF u`,[userId])).rows[0];
      if (!u) throw denied();
      if (u.phone_verified_at) throw new HttpError(409,'Mobile number already verified.');
      const now=this.clock(),at=new Date(now);
      const count=(await c.query<{cnt:number;recent:Date|null}>(`SELECT count(*)::int AS cnt,max(created_at) AS recent
        FROM customer_phone_verifications WHERE user_id=$1 AND created_at>$2`,[userId,new Date(now-3_600_000)])).rows[0]!;
      if(count.cnt>=5)throw new RateLimitError(3600);
      if(count.recent && +new Date(count.recent)>now-60_000)throw new RateLimitError(60);
      await c.query('UPDATE customer_phone_verifications SET closed_at=$2 WHERE user_id=$1 AND closed_at IS NULL',[userId,at]);
      const code=generateNumericOtp(6),expires=new Date(now+CHALLENGE_MS);
      const result=(await c.query<{id:string}>(`INSERT INTO customer_phone_verifications(user_id,phone,code_hash,created_at,expires_at)
        VALUES($1,$2,$3,$4,$5) RETURNING id`,[userId,u.phone,hmacSha256Hex(this.pepper,'customer-verify:'+userId+':'+u.phone+':'+code),at,expires])).rows[0]!;
      return {id:result.id,code,expiresAt:expires.toISOString()};
    });
  }
  async queue(limit:number,offset:number) {
    return (await this.pool.query(`SELECT v.id,v.user_id AS "userId",v.phone,u.full_name AS "fullName",v.expires_at AS "expiresAt"
      FROM customer_phone_verifications v JOIN users u ON u.id=v.user_id
      WHERE v.closed_at IS NULL AND v.expires_at>$1 AND v.attempts<5
        AND u.phone_verified_at IS NULL AND u.is_active AND u.deleted_at IS NULL
      ORDER BY v.created_at,v.id LIMIT $2 OFFSET $3`,[new Date(this.clock()),limit,offset])).rows;
  }
  async approve(actor:string,id:string,senderPhone:string,code:string) {
    return this.resolvePhone(actor,id,senderPhone,code);
  }
  // Only called from the interactive host CLI after independent sender confirmation.
  async verifyFirstOperator(userId:string,senderPhone:string,code:string) {
    const challenge=await this.pool.query<{id:string}>(
      'SELECT id FROM customer_phone_verifications WHERE user_id=$1 AND closed_at IS NULL ORDER BY created_at DESC LIMIT 1',[userId]);
    if(!challenge.rows[0])throw new HttpError(409,'No pending challenge.');
    return this.resolvePhone(null,challenge.rows[0].id,senderPhone,code,userId);
  }
  private async resolvePhone(actor:string|null,id:string,senderPhone:string,code:string,expectedUser?:string) {
    const result=await transaction(this.pool,async c=>{
      if(actor===null){
        await c.query('SELECT pg_advisory_xact_lock(710011)');
        if(!expectedUser || (await c.query('SELECT 1 FROM admin_accounts LIMIT 1')).rowCount)return false;
      }
      // Lock user first, then the challenge, in the same order as issuance.
      const owner=(await c.query<{user_id:string}>('SELECT user_id FROM customer_phone_verifications WHERE id=$1',[id])).rows[0];
      if (!owner || (expectedUser && owner.user_id!==expectedUser)) return false;
      const u=(await c.query<Customer>('SELECT id,phone,full_name,phone_verified_at FROM users WHERE id=$1 AND is_active AND deleted_at IS NULL FOR UPDATE',[owner.user_id])).rows[0];
      const v=(await c.query<{phone:string;code_hash:string;expires_at:Date;attempts:number;closed_at:Date|null}>('SELECT phone,code_hash,expires_at,attempts,closed_at FROM customer_phone_verifications WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if (!u||!v||u.phone_verified_at||v.closed_at||v.attempts>=5||+new Date(v.expires_at)<=this.clock())return false;
      if (senderPhone!==v.phone||u.phone!==v.phone||!safeEqualHex(v.code_hash,hmacSha256Hex(this.pepper,'customer-verify:'+u.id+':'+v.phone+':'+code))) {
        await c.query('UPDATE customer_phone_verifications SET attempts=attempts+1 WHERE id=$1',[id]);
        return false;
      }
      const now=new Date(this.clock());
      await c.query('UPDATE users SET phone_verified_at=$2 WHERE id=$1',[u.id,now]);
      await c.query('UPDATE customer_phone_verifications SET closed_at=$2,approved_by=$3 WHERE id=$1',[id,now,actor]);
      await c.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,after_data)
        VALUES($1,'admin.customer_phone.verify','customer_phone_verification',$2,$3)`,
        [actor,id,{userId:u.id,method:actor===null?'bootstrap_whatsapp':'whatsapp'}]);
      return true;
    });
    if(!result)throw new HttpError(409,'Invalid, expired or already resolved verification.');
    return {ok:true as const};
  }
}
