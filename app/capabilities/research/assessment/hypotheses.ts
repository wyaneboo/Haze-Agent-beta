import { historicalPeriod, researchGeography } from './materials.js';
import { exploratoryDesign } from './exploratory.js';

// These are proposals to investigate. Neither the implementing party nor a
// causal effect is a fact inferred from an article. Only fixed topics can be
// sent to a provider, never the phrase or raw text found in the original.
const designs = [
  {
    phrase:
      /^(?:school )?(?:air quality|haze) (?:lessons?|education|workshops?)$/i,
    topic: 'air quality education',
    implementer: 'School administrators and teachers',
    action:
      'Test pre-season lessons on understanding haze alerts against usual school communications.',
    check:
      'Verify safeguarding, language access, attendance, learning and behaviour during an actual alert.',
  },
  {
    phrase:
      /^(?:clean air|air filtration|air purifier) (?:vouchers?|subsidies)$/i,
    topic: 'filtration subsidies',
    implementer: 'Local welfare agencies',
    action:
      'Compare pre-season vouchers for household filtration with usual assistance.',
    check:
      'Verify eligibility, redemption, supplier capacity, household costs and unequal access.',
  },
  {
    phrase:
      /^(?:public |community )?clean[ -]air (?:shelters?|rooms?|centres?|centers?)$/i,
    topic: 'clean air shelters',
    implementer: 'Municipal facility managers',
    action:
      'Open filtered community shelters during haze alerts and compare access with usual services.',
    check:
      'Verify opening hours, filtration, safe capacity, travel exposure and access for residents with limited mobility.',
  },
  {
    phrase: /^(?:additional |extra )?paid (?:rest )?breaks?$/i,
    topic: 'paid rest breaks',
    implementer: 'Employers and worker representatives',
    action:
      'Offer paid breaks in clean indoor spaces during high exposure shifts and compare with usual breaks.',
    check:
      'Verify indoor exposure, shift coverage, wage protection and task displacement.',
  },
  {
    phrase:
      /^(?:voluntary |temporary )?(?:remote work|home[ -]based (?:work|shifts)|telecommuting|working from home)$/i,
    topic: 'remote work',
    implementer: 'Employers and worker representatives',
    action:
      'Offer remote shifts during haze alerts for eligible roles and compare with usual attendance.',
    check:
      'Verify eligibility, home exposure, equipment costs and unequal access for on-site workers.',
  },
  {
    phrase:
      /^(?:portable |indoor )?(?:HEPA )?air (?:filters?|cleaners?|purifiers?|filtration)$/i,
    topic: 'indoor air filtration',
    implementer: 'Building operators',
    action:
      'Test filtration in occupied rooms during haze alerts against usual ventilation.',
    check:
      'Verify sizing, maintenance, room occupancy, measured exposure and operating costs.',
  },
  {
    phrase: /^(?:N95 |P2 |particulate )?(?:respirators?|face masks?|masks?)$/i,
    topic: 'respiratory protection',
    implementer: 'Occupational health teams',
    action:
      'Compare a supervised respiratory protection programme during haze with usual provision.',
    check:
      'Verify suitability, fitting, supply, adherence and exclusions for people unable to participate.',
  },
  {
    phrase:
      /^(?:early warning systems?|air quality (?:alerts?|warnings?)|haze (?:alerts?|warnings?))$/i,
    topic: 'air quality alerts',
    implementer: 'Public information services',
    action:
      'Compare targeted early alerts ahead of haze with usual public announcements.',
    check:
      'Verify warning accuracy, language coverage, access without a phone, response and alert fatigue.',
  },
  {
    phrase: /^(?:peatland restoration|peatland rewetting|peatlands?)$/i,
    topic: 'peatland restoration',
    implementer: 'Land managers and environmental authorities',
    action:
      'Compare pre-season peatland restoration with usual management in potential source areas.',
    check:
      'Verify source attribution, land rights, approvals, hydrology and effects on neighbouring communities.',
  },
];

export function knownIntervention(phrase: string) {
  return designs.find((d) => d.phrase.test(phrase));
}

export function hypothesis(
  question: string,
  passage: string,
  mechanism: string,
) {
  const candidate =
    knownIntervention(mechanism) ?? exploratoryDesign(passage, mechanism);
  if (!candidate) return;
  const scope = matchedEpisode(question, passage);
  if (!scope) return;
  const { topic, implementer, action, check } = candidate;
  return { topic, implementer, action, check, ...scope };
}

export function matchedEpisode(question: string, passage: string) {
  if (!/\b(?:haze|smog|wildfire smoke|air pollution|PM2\.?5)\b/i.test(passage))
    return;
  const where = researchGeography(question);
  const found = researchGeography(passage);
  const period = historicalPeriod(question);
  const observed = historicalPeriod(passage);
  if (
    !where ||
    !found ||
    where.level !== found.level ||
    where.name !== found.name ||
    !period ||
    !observed ||
    period.start !== observed.start ||
    period.end !== observed.end
  )
    return;
  return { scope: where.name, ...period };
}
