import { z } from 'zod';
import type { SettingsService } from './settings.js';

export async function windowRules(settings: SettingsService) {
  const slots = await settings.getSetting(
    'windows.slots',
    z
      .array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/))
      .min(1)
      .refine((a) => a.every((s, i) => !i || s > a[i - 1]!)),
  );
  const cutoff = await settings.getPositiveIntSetting('windows.cutoff_minutes');
  const maxMinutes = await settings.getPositiveIntSetting('orders.slot_max_minutes');
  return { slots, cutoff, maxMinutes };
}
export function windowsOn(date: Date, rules: Awaited<ReturnType<typeof windowRules>>) {
  const day = new Date(date.getTime() + 330 * 60000).toISOString().slice(0, 10);
  const starts = rules.slots.map((t) => new Date(day + 'T' + t + ':00+05:30'));
  return starts.map((start, i) => ({ start, end: starts[i + 1] ?? new Date(+start + 7200000) }));
}
