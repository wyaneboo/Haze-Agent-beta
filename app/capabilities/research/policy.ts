import { z } from 'zod';
import { TaskError } from '../../contracts/tasks.js';

export const categories = [
  'mortality',
  'public_health',
  'financial_losses',
  'social_welfare',
  'productivity',
] as const;
export type Category = (typeof categories)[number];
export const categorySchema = z.enum(categories);
const minutes = z
  .int()
  .min(1)
  .max(7 * 24 * 60);
const cadence = z
  .strictObject({ min: minutes, normal: minutes, max: minutes })
  .refine((c) => c.min <= c.normal && c.normal <= c.max);
const allowance = z.int().min(0).max(1_000_000).nullable();
export const settingsSchema = z.strictObject({
  categories: z
    .array(
      z.strictObject({
        id: categorySchema,
        enabled: z.boolean(),
        weight: z.number().min(0).max(10000),
      }),
    )
    .length(5)
    .refine(
      (rows) =>
        new Set(rows.map((r) => r.id)).size === 5 &&
        (!rows.some((r) => r.enabled) ||
          rows.some((r) => r.enabled && r.weight > 0)),
    ),
  cadence: z.strictObject({
    news: cadence,
    literature: cadence,
    discovery: cadence,
    reassessment: cadence,
  }),
  adaptive: z.boolean(),
  concurrency: z.int().min(1).max(2),
  iterations: z.int().min(1).max(10),
  target: z.number().min(10).max(100),
  tolerance: z.number().min(0).max(10),
  cases: z.int().min(1).max(100),
  auto_reassess: z.boolean(),
  investigate_uncertainty: z.boolean(),
  retain_leaders: z.boolean(),
  daily: z.strictObject({
    model_calls: allowance,
    tool_calls: allowance,
    searches: allowance,
  }),
});
export type Settings = z.infer<typeof settingsSchema>;
export type Activity = keyof Settings['cadence'];
export type Spend = Record<keyof Settings['daily'], number>;
export const defaults: Settings = {
  categories: categories.map((id, i) => ({
    id,
    weight: [35, 25, 20, 12, 8][i]!,
    enabled: true,
  })),
  cadence: {
    news: { min: 2, normal: 10, max: 60 },
    literature: { min: 30, normal: 360, max: 1440 },
    discovery: { min: 15, normal: 120, max: 720 },
    reassessment: { min: 30, normal: 1440, max: 4320 },
  },
  adaptive: true,
  concurrency: 2,
  iterations: 10,
  target: 10,
  tolerance: 10,
  cases: 100,
  auto_reassess: true,
  investigate_uncertainty: true,
  retain_leaders: true,
  daily: { model_calls: null, tool_calls: null, searches: null },
};
export function allocation(settings: Settings) {
  const total = settings.categories.reduce(
    (sum, row) => sum + (row.enabled ? row.weight : 0),
    0,
  );
  return Object.fromEntries(
    settings.categories.map((r) => [
      r.id,
      r.enabled && total ? (r.weight * 100) / total : 0,
    ]),
  ) as Record<Category, number>;
}
export const iso = (now: number) => new Date(now).toISOString();
// Malaysia observes UTC+08 year-round. Use an absolute date for the next local midnight.
export function accountingDay(now: number) {
  const start =
    Math.floor((now + 28_800_000) / 86_400_000) * 86_400_000 - 28_800_000;
  return { start: iso(start), reset_at: iso(start + 86_400_000) };
}
export function interval(
  settings: Settings,
  activity: Activity,
  unchanged: number,
  changed: boolean,
) {
  const { min, normal, max } = settings.cadence[activity];
  const factor = !settings.adaptive
    ? 1
    : changed
      ? 0.5
      : 2 ** Math.min(unchanged, 8);
  return Math.min(max, Math.max(min, normal * factor)) * 60000;
}
export function categoryFor(question: string): Category | undefined {
  if (
    /\b(?:work[ -]?days?|absenteeism|productivity|working hours?)\b/i.test(
      question,
    )
  )
    return 'productivity';
  if (/\b(?:deaths?|fatalities|mortality|lives)\b/i.test(question))
    return 'mortality';
  if (/\b(?:welfare|quality of life|well[ -]?being)\b/i.test(question))
    return 'social_welfare';
  if (
    /\b(?:income|financial|economic|costs?|monetary|MYR|GDP)\b/i.test(question)
  )
    return 'financial_losses';
  if (
    /\b(?:health|asthma|morbidity|admissions?|hospitali[sz]ations?|illness(?:es)?)\b/i.test(
      question,
    )
  )
    return 'public_health';
  return undefined;
}
/** Explicit limits on sources take precedence over research intent. */
export function isSourceRestricted(text: string): boolean {
  const normalized = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[\s\p{Dash_Punctuation}]+/gu, ' ');
  return (
    /\b(?:offline|off line|local only)\b/.test(normalized) ||
    /\b(?:do not|don't|must not|never|without|avoid) (?:send(?:ing)?|upload(?:ing)?|transmit(?:ting)?|shar(?:e|ing))\b/.test(
      normalized,
    ) ||
    /\b(?:no|do not|don't|without|avoid|never) (?:(?:use|using|access|accessing|consult|consulting|connect to|connecting to|perform|performing|run|running) )?(?:(?:the|a|any) )?(?:internet|network|brows\w*|search\w*|online|web|external)\b/.test(
      normalized,
    ) ||
    // Possessives distinguish "only my reports" from "only reports from public websites".
    /\b(?:only|solely|exclusively) (?:(?:use|using|from|with|on|consult|consider) )?(?:my|our) (?:data|datasets?|inputs?|reports?|evidence|sources?|records?|materials?)\b/.test(
      normalized,
    ) ||
    // "Only use my files" and "use only the attached report".
    /\b(?:only|solely|exclusively) (?:(?:use|using|from|with|on|consult|consider) )?(?:(?:my|our|the|these|this) )?(?:provided|existing|uploaded|attached|stored|local|saved|files?|documents?|attachments?|notes?)\b/.test(
      normalized,
    ) ||
    // "From the attached file only" and "using my data alone".
    /\b(?:files?|attachments?|documents?|notes?|(?:my|our|provided|existing|uploaded|attached|stored|local|saved) (?:data|datasets?|inputs?|reports?|evidence|sources?|records?|materials?)) (?:only|alone|exclusively|solely)\b/.test(
      normalized,
    )
  );
}
export function isResearchQuestion(question: string) {
  if (isSourceRestricted(question)) return false;
  if (
    /^\s*(?:summari[sz]e|rewrite|translate|open|show|list|format|export)\b/i.test(
      question,
    )
  )
    return false;
  return (
    /\b(?:haze|smog|PM2\.?5|particulate matter|air pollution|wildfire smoke)\b/i.test(
      question,
    ) &&
    /\b(?:reduc\w*|avoid\w*|prevent\w*|mitigat\w*|interventions?|damage|loss(?:es)?|lost|attributable|research|estimate|fewer|cut|lower)\b/i.test(
      question,
    ) &&
    !!categoryFor(question)
  );
}
export const topics: Record<Category, string> = {
  mortality: 'deaths attributable to haze',
  public_health: 'haze-related hospital admissions',
  financial_losses: 'income losses attributable to haze',
  social_welfare: 'social welfare losses attributable to haze',
  productivity: 'workdays lost to haze',
};
export function conflict(message: string): never {
  throw new TaskError(409, 'research_conflict', message);
}
export function invalid(message: string): never {
  throw new TaskError(400, 'invalid_research_request', message);
}
export function missing(): never {
  throw new TaskError(
    404,
    'research_not_found',
    'Research record or route not found in this workspace and execution mode.',
  );
}
