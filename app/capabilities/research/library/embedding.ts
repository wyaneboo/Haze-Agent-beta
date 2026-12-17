/** Local, deterministic sparse concept embedding for haze research.
 * Each activated concept is one dimension in a unit vector. Bump the
 * model id for any change to the vocabulary or normalisation. */
export const model = 'haze-concepts-v1';
const vocabulary = [
  /telecommut\w*|telework\w*|remote work\w*|work\w* (?:remotely|from home)|home based work|wfh/,
  /absenteeism|absences?|workdays?|days? (?:of work )?(?:missed|lost)|missed work|lost (?:shifts?|productivity)|productivity loss/,
  /masks?|face coverings?|respirators?|n95|ffp2/,
  /purifiers?|filtration|filters?|hepa|air cleaners?/,
  /indoor\w*|inside|shelter\w*|clean air spaces?/,
  /outdoor\w*|outside|open air/,
  /reschedul\w*|stagger\w*|shift changes?|change\w* (?:the )?hours|flexible hours/,
  /workers?|workforce|employees?|staff|labourers?|personnel/,
  /students?|pupils?|schoolchildren/,
  /schools?|classrooms?|educational facilities/,
  /haze|smog|smoke|air pollution/,
  /peat\w*|wildfires?|burning|forest fires?/,
  /fine (?:particles?|particulate matter)|pm2 5|pm25/,
  /hospitali[zs]ations?|admissions?|inpatients?/,
  /fatalities|mortality|deaths?/,
  /asthma|breathing|respiratory|pulmonary|lungs?/,
  /adoption|uptake|participation|compliance|adherence/,
  /costs?|expenses?|expenditure|spending/,
  /warnings?|alerts?|advisories|notifications?/,
  /seniors?|elderly|older adults?/,
  /children|kids|minors?/,
  /effectiveness|efficacy|impact/,
].map((pattern) => new RegExp('\\b(?:' + pattern.source + ')\\b'));

export function embed(value: string) {
  const words = value.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  const dimensions = vocabulary.flatMap((pattern, i) =>
    pattern.test(words) ? [i] : [],
  );
  return dimensions.map((dimension) => ({
    dimension,
    weight: 1 / Math.sqrt(dimensions.length),
  }));
}
