const { z } = require('zod');

const id = z.coerce.number().int().positive();
const positiveInt = z.number().int().positive();

const money = z
  .union([z.number(), z.string()])
  .transform((v) => String(v).trim())
  .pipe(z.string().regex(/^\d+(\.\d{1,2})?$/, 'Must be a non-negative amount with at most 2 decimals'));

const dateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), 'Invalid date');

const todayString = () => new Date().toISOString().slice(0, 10);

const dateRange = z
  .object({ from: dateString.optional(), to: dateString.optional(), format: z.enum(['json', 'csv']).default('json') })
  .transform((v) => {
    const to = v.to ?? todayString();
    const from = v.from ?? new Date(Date.parse(`${to}T00:00:00Z`) - 29 * 86400000).toISOString().slice(0, 10);
    return { ...v, from, to };
  })
  .refine((v) => v.from <= v.to, { message: '"from" must not be after "to"' });

const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

module.exports = { z, id, positiveInt, money, dateString, todayString, dateRange, pagination };
