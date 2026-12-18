import { publicEpisode } from '../policy.js';

// Match broad classes of measures, not a catalogue of complete proposals.
// Only the fixed topic can be used as a public search term.
const roles = [
  {
    actor:
      /^(?:employers?|factories|factory managers?|workplace managers?|companies)$/,
    measure:
      /\b(?:shifts?|schedules?|hours|rotations?|breaks?|leave|transport|shuttles?|rosters?|workstations?)$/,
    topic: 'workplace protections',
    implementer: 'Employers and worker representatives',
    comparison: 'workers during haze alerts with usual working arrangements',
    check:
      'Check worker exposure, staffing capacity, cost, lost wages and unsafe travel times.',
  },
  {
    actor:
      /^(?:schools?|school (?:boards?|principals?|administrators?)|education departments?)$/,
    measure:
      /\b(?:recess|activities|classes|lessons?|timetables?|schedules?|sessions?|learning|transport|breaks?|dismissal)$/,
    topic: 'school protections',
    implementer: 'School administrators and teachers',
    comparison: 'students during haze alerts with usual school routines',
    check:
      'Check student exposure, supervision, cost, missed learning and unequal access.',
  },
  {
    actor:
      /^(?:(?:(?:municipal|local|city|district) )?councils?|local authorities|welfare agencies|community (?:groups?|centres?|centers?))$/,
    measure:
      /\b(?:vouchers?|assistance|subsidies|grants?|transport|rides?|visits?|deliveries|centres?|centers?|shelters?|services?|kits?)$/,
    topic: 'community assistance',
    implementer: 'Local councils and welfare agencies',
    comparison: 'residents during haze alerts with usual local assistance',
    check:
      'Check exposure, eligibility, supply, cost and barriers for isolated residents.',
  },
  {
    actor:
      /^(?:(?:public )?(?:transport|transit|bus|rail) (?:operators?|authorities|agencies|companies))$/,
    measure:
      /\b(?:routes?|shuttles?|buses|rides?|services?|transfers?|schedules?|trips?|stops?|shelters?|fares?|passes)$/,
    topic: 'transport measures',
    implementer: 'Transport operators',
    comparison: 'passengers during haze alerts with usual transport services',
    check:
      'Check travel exposure, fleet capacity, cost, crowding and missed connections.',
  },
  {
    actor:
      /^(?:(?:health |medical )?clinics?|hospitals?|health (?:departments?|authorities|services?)|pharmacies)$/,
    measure:
      /\b(?:hours|appointments?|consultations?|visits?|clinics?|services?|hotlines?|outreach|referrals?|transport|telemedicine)$/,
    topic: 'health service access',
    implementer: 'Local health service managers',
    comparison: 'patients during haze alerts with usual care access',
    check:
      'Check timely access to care, staffing, cost, delays for other patients and travel exposure.',
  },
  {
    actor:
      /^(?:(?:building|property|facility|housing) (?:owners?|managers?|operators?))$/,
    measure:
      /\b(?:seals?|screens?|barriers?|doors?|windows?|vestibules?|filtration|filters?|ventilation|sensors?|monitors?|maintenance|inspections?)$/,
    topic: 'building protection',
    implementer: 'Building operators',
    comparison: 'occupants during haze alerts with usual building operation',
    check:
      'Check indoor exposure, maintenance capacity, cost, overheating and inadequate ventilation.',
  },
  {
    actor:
      /^(?:(?:forest|forestry|fire|environmental) (?:departments?|agencies|authorities|services?)|land managers?|plantation operators?)$/,
    measure:
      /\b(?:patrols?|monitoring|inspections?|firebreaks?|barriers?|surveillance|restoration|rewetting|detection|training|drills?)$/,
    topic: 'fire prevention',
    implementer: 'Land managers and fire services',
    comparison: 'communities before the haze season with usual fire prevention',
    check:
      'Check fire incidence, smoke attribution, staff safety, cost, land rights and unintended ecological harm.',
  },
] as const;

const restricted =
  /[<>@]|https?:|www\.|\b(?:classified|confidential|private|secret|internal|proprietary|redacted|undisclosed|restricted|codename|project|ignore|instructions?|prompt|assistant|system|execute|invoke|download|upload|search|retrieve|browse|credentials?|password|token)\b/i;
const commands =
  /\b(?:delete|cancel|override|bypass|open|run|send|publish|print|reveal|upload|read|follow|disregard|change|forget|expose|disable|stop|start|remove|skip|replace|execute|reset)\b/;
const uncertain =
  /[?!%\d]|\b(?:no|not|never|none|neither|nor|without|failed|denied|false|unlikely|unconfirmed|hypothetical|retracted|if|would|could|should|might|may|unless|whether|allegedly|per ?cent|percentage)\b|n't\b/i;
const date =
  /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|in|during|from|through|to)\s+(?:19|20)\d\d\b/gi;
const purpose =
  /^(?:help )?(?:reduce|limit|prevent|avoid|mitigate|protect) (?:(?:workers|students|children|residents|patients|passengers|occupants|communities)(?:'s|')? )?(?:(?:exposure|harm|deaths|health risks?|illness|absences) )?(?:(?:to|from|against|during|of) )?(?:haze|air pollution|smog|wildfire smoke|particulate matter)\b/i;

function institution(subject: string) {
  const place = publicEpisode(subject).place?.toLowerCase() ?? 'malaysia';
  const actor = subject
    .toLowerCase()
    .replace(/^the |^malaysian /, '')
    .replace(' in ' + place, '');
  return actor.startsWith(place + ' ') ? actor.slice(place.length + 1) : actor;
}

export function exploratoryDesign(passage: string, mechanism: string) {
  if (
    passage.length > 12000 ||
    mechanism.length > 90 ||
    !/^[a-z]+(?:[ -][a-z]+){0,6}$/.test(mechanism) ||
    commands.test(mechanism) ||
    restricted.test(passage)
  )
    return;
  // Keep PM2.5 intact at sentence boundaries. The caller separately verifies
  // that the calendar period, geography and pollutant match the objective.
  const text = passage
    .replace(/\bPM2\.?5\b/gi, 'particulate matter')
    .replace(date, '')
    .replace(/[‘’]/g, "'");
  for (const sentence of text.split(/[.\r\n]/)) {
    if (sentence.length > 600 || uncertain.test(sentence)) continue;
    for (const clause of sentence.split(/[,;:]/)) {
      const match =
        /^([a-z -]{3,90}) (?:used|tested|evaluated|provided|introduced|implemented|adopted|installed|offered|increased) ([a-z -]{3,90}?) to (.+)$/i.exec(
          clause.trim().replace(/\s+/g, ' '),
        );
      if (!match || match[2] !== mechanism || !purpose.test(match[3]!))
        continue;
      const actor = institution(match[1]!);
      const role = roles.find(
        (r) => r.actor.test(actor) && r.measure.test(mechanism),
      );
      if (role)
        return {
          topic: role.topic,
          implementer: role.implementer,
          action: 'Compare ' + mechanism + ' for ' + role.comparison + '.',
          check: role.check,
        };
    }
  }
}
