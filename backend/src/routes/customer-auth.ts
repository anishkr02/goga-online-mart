import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { createRequireRole } from '../middleware/auth.js';
import { adminGuard } from '../middleware/admin.js';
import type { CustomerAuthService } from '../services/customer-auth.js';
import { normalizedPhoneSchema } from './validation.js';
import { page, auditedChange } from './admin-reviews.js';
const password=z.string().min(1).max(128);
const pin=z.string().regex(/^\d{4}$/);
const deviceId=z.string().trim().min(4).max(128);
export const customerRegisterBody=z.object({
  phone:normalizedPhoneSchema,confirmPhone:normalizedPhoneSchema,fullName:z.string().trim().min(1).max(120),
  password,pin,deviceId,
}).strict();
export const customerPinRegisterBody=z.object({
  phone:normalizedPhoneSchema,confirmPhone:normalizedPhoneSchema,fullName:z.string().trim().min(1).max(120),pin,deviceId,
}).strict();
export const customerPinLoginBody=z.object({phone:normalizedPhoneSchema,pin,deviceId}).strict();
const deviceToken=z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const customerLoginBody=z.object({phone:normalizedPhoneSchema,password,deviceId,pin:pin.optional(),deviceToken:deviceToken.optional()}).strict();
export const throttleClearBody=z.object({identifier:normalizedPhoneSchema,reason:z.string().trim().min(5).max(500)}).strict();
export const customerLoginIssueBody=z.object({phone:normalizedPhoneSchema,requestedFromThisNumber:z.literal(true)}).strict();
export const customerActivateBody=z.object({code:z.string().trim().min(16).max(40),password,pin,deviceId}).strict();
export const customerPinBody=z.object({deviceToken:z.string().regex(/^[A-Za-z0-9_-]{43}$/),pin}).strict();
export const customerVerifyBody=z.object({senderPhone:normalizedPhoneSchema,code:z.string().regex(/^\d{6}$/)}).strict();
export function registerCustomerAuth(app:FastifyInstance,pool:Pool,pepper:string,clock:()=>number,service:CustomerAuthService,operators:{clearGuessLimit(phone:string):Promise<boolean>},pinOnly=false) {
  const requirePinMode=()=>{if(!pinOnly)throw new HttpError(404,'PIN sign-up is switched off.');};
  app.post('/auth/customer/pin/register',async(req,reply)=>{requirePinMode();
    return reply.code(201).send(await service.registerPin(customerPinRegisterBody.parse(req.body),req.rateLimitIp));});
  app.post('/auth/customer/pin/login',async(req)=>{requirePinMode();
    return service.loginAccountPin(customerPinLoginBody.parse(req.body),req.rateLimitIp);});
  const customer={preHandler:createRequireRole(pool,pepper,['customer'],clock)};
  const read={preHandler:adminGuard(pool,pepper,clock,['support','operations'])};
  const approve={preHandler:adminGuard(pool,pepper,clock,['support','operations'],true)};
  app.post('/auth/customer/register',async(req,reply)=>{
    if(pinOnly) throw new HttpError(404,'Password registration is switched off.');
    return reply.code(201).send(await service.register(customerRegisterBody.parse(req.body),req.rateLimitIp));
  });
  app.post('/auth/customer/login',async(req)=>service.login(customerLoginBody.parse(req.body)));
  app.post('/auth/customer/activate',async(req)=>service.activateCustomerLogin(customerActivateBody.parse(req.body),req.rateLimitIp));
  app.post('/admin/customer-logins',{preHandler:adminGuard(pool,pepper,clock,['operations'],true)},async(req,reply)=>{
    reply.header('cache-control','no-store');
    return service.issueCustomerLogin(req.auth!.userId,customerLoginIssueBody.parse(req.body).phone);
  });
  app.post('/auth/customer/login/pin',async(req)=>service.loginPin(customerPinBody.parse(req.body)));
  app.get('/auth/customer/status',customer,async(req)=>service.status(req.auth!.userId));
  app.post('/auth/customer/phone-verification',customer,async(req)=>service.challenge(req.auth!.userId));
  // Lets an administrator release a customer who is being slowed down by someone else's guesses.
  const clear={preHandler:adminGuard(pool,pepper,clock,['operations'],true)};
  app.post('/admin/auth-throttle/clear',clear,async(req)=>{
    const b=throttleClearBody.parse(req.body);
    const key=service.guessLimitKey(b.identifier);
    return auditedChange(pool,req.auth!.userId,'auth_throttle',key,'auth_throttle.clear',async()=>{
      const seller=await operators.clearGuessLimit(b.identifier);
      return {cleared:service.clearGuessLimit(b.identifier)||seller,reason:b.reason};});
  });
  app.get('/admin/customer-phone-verifications',read,async(req)=>{
    const {limit,offset}=page.parse(req.query);return service.queue(limit,offset);
  });
  app.post('/admin/customer-phone-verifications/:id/approve',approve,async(req)=>{
    const {id}=z.object({id:z.string().uuid()}).parse(req.params);
    const b=customerVerifyBody.parse(req.body);
    return service.approve(req.auth!.userId,id,b.senderPhone,b.code);
  });
}
