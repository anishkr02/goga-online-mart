import { z } from 'zod';
import { HttpError } from '../errors.js';
import { normalizePhone } from '../services/phone.js';

export const normalizedPhoneSchema = z.string().transform((value, ctx) => {
  try {
    return normalizePhone(value);
  } catch (err) {
    if (!(err instanceof HttpError)) {
      throw err;
    }
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: err.publicMessage,
    });
    return z.NEVER;
  }
});
