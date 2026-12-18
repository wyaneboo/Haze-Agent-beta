/** Local, deterministic sparse concept embedding for haze research.
 * Each activated concept is one dimension in a unit vector. Bump the
 * model id for any change to the vocabulary or normalisation. */
export const model = 'haze-concepts-v2';

// Keep a modifier close to its subject. A school study may also describe
// smaller costs or higher participation elsewhere in the same entry.
function nearby(left: RegExp, right: RegExp) {
  const pair = (a: RegExp, b: RegExp) =>
    '(?:' + a.source + ') (?:[a-z0-9]+ ){0,3}(?:' + b.source + ')';
  return new RegExp(pair(left, right) + '|' + pair(right, left));
}

const classDensity =
  /class(?:room)? (?:sizes?|occupancy|capacity|density|crowding)|(?:students?|pupils?|learners?|children) (?:per|in each|to a) (?:class|classroom|group|cohort)|(?:saiz|kapasiti|kepadatan) (?:kelas|bilik darjah)|(?:murid|pelajar) (?:sekelas|(?:bagi )?(?:setiap|satu) (?:kelas|kumpulan))/;
const employer = /employers?|business owners?|majikan|pemilik perniagaan/;
const manager = /managers?|supervisors?|pengurus|penyelia/;
const repayment =
  /reimburs\w*|refund\w*|repay\w*|repaid|bayaran balik|membayar balik|tuntutan balik/;
const compensation = /compensat\w*|indemnit\w*|pampasan|ganti rugi/;
const payment = new RegExp(repayment.source + '|' + compensation.source);

const vocabulary = [
  // Exposure control and workplace arrangements.
  /telecommut\w*|telework\w*|remote (?:work\w*|shifts?)|work\w* (?:remotely|from home)|home based work|wfh|(?:be)?kerja (?:dari rumah|jarak jauh)/,
  /absenteeism|absences?|work ?days?|days? (?:of work )?(?:missed|lost)|missed work|lost (?:shifts?|productivity)|productivity loss|ketidakhadiran|hari bekerja|hari kerja|kehilangan produktiviti/,
  /sick (?:days?|leave)|medical leave|cuti sakit/,
  /(?:paid|wage protected) (?:rest )?(?:breaks?|periods?)|rehat (?:berbayar|bergaji)/,
  /masks?|face coverings?|respirators?|n95|ffp2|pelitup muka|topeng muka/,
  /purifiers?|filtration|filters?|hepa|air cleaners?|(?:pembersih|penapis|penapisan) udara/,
  /indoor\w*|inside|shelter\w*|clean air (?:spaces?|rooms?|centres?)|dalam bangunan|pusat perlindungan|ruang udara bersih/,
  /outdoor\w*|outside|open air|luar bangunan|luar rumah|di luar/,
  /reschedul\w*|stagger\w*|shift changes?|(?:chang\w*|adjust\w*) (?:the |employee )?(?:work(?:ing)? hours|hours|shifts?)|flexible (?:work(?:ing)? )?(?:hours|schedul\w*)|penjadualan semula|(?:perubahan|penggiliran) syif|waktu kerja (?:fleksibel|anjal)/,
  /workers?|workforce|employees?|staff|labou?rers?|personnel|pekerja|kakitangan|tenaga kerja/,
  /workplace\w*|occupational|tempat kerja|kesihatan pekerjaan/,
  // A related payment can be useful to investigate. Keep the roles and
  // payment types separate so exact combinations have stronger support.
  employer,
  manager,
  repayment,
  compensation,
  payment,
  nearby(payment, new RegExp(employer.source + '|' + manager.source)),
  /income|wages?|earnings|salar(?:y|ies)|pendapatan|gaji|upah/,
  /subsid\w*|vouchers?|baucar|bantuan kewangan/,
  /costs?|expenses?|expenditure|spending|kos|perbelanjaan/,
  /social welfare|well ?being|quality of life|kebajikan|kesejahteraan|kualiti hidup/,
  // Schools and density. Enrolment changes alone do not imply class sizes.
  /students?|pupils?|schoolchildren|murid|pelajar/,
  /schools?|classrooms?|educational facilities|sekolah|bilik darjah/,
  classDensity,
  nearby(
    classDensity,
    /smaller|fewer|less|low(?:er)?|reduc\w*|decreas\w*|limit\w*|caps?|capped|split\w*|(?:meng|peng)?kurang\w*|mengurang\w*|pengurang\w*|(?:menge)?kecil\w*|hadkan|mengehadkan/,
  ),
  nearby(
    classDensity,
    /larger|more|high(?:er)?|increas\w*|expand\w*|(?:menam|bertam)bah\w*|besar|peningkatan/,
  ),
  /school clos\w*|clos\w* schools?|penutupan sekolah|sekolah ditutup/,
  // Environmental exposures.
  /haze|smog|smoke|air pollution|jerebu|asap|pencemaran udara/,
  /peat\w*|wildfires?|burning|forest fires?|gambut|kebakaran hutan|pembakaran terbuka/,
  /rewetting|peatland restoration|pemulihan (?:tanah )?gambut/,
  /fine (?:particles?|particulate matter)|pm ?2 ?5|zarah halus|partikel halus/,
  /warnings?|alerts?|advisor(?:y|ies)|notifications?|amaran|peringatan/,
  // Public health outcomes and care settings stay independently searchable.
  /(?:public|community|population) health|kesihatan (?:awam|masyarakat|komuniti)/,
  /hospitali[zs]ations?|hospital admissions?|admitted to (?:the )?hospital|inpatients?|kemasukan (?:ke )?hospital|pesakit dalam/,
  /emergency (?:departments?|visits?|rooms?|care)|jabatan kecemasan|rawatan kecemasan/,
  /outpatients?|ambulatory care|pesakit luar/,
  /primary care|clinics?|access to care|healthcare access|klinik|penjagaan primer|akses (?:kepada )?rawatan/,
  /morbidity|illness\w*|diseases?|morbiditi|penyakit/,
  /fatalit(?:y|ies)|mortality|deaths?|kematian|mortaliti/,
  /asthma|breathing|respiratory|pulmonary|lungs?|asma|pernafasan|sesak nafas|paru paru/,
  /asthma|asma/,
  /screenings?|health checks?|saringan|pemeriksaan kesihatan/,
  /seniors?|elderly|older adults?|warga (?:emas|tua)/,
  /children|child|kids|minors?|kanak kanak/,
  /adoption|uptake|participation|compliance|adherence|penyertaan|pematuhan/,
  /effectiveness|efficacy|impact|keberkesanan|kesan/,
].map((pattern) => new RegExp('\\b(?:' + pattern.source + ')\\b'));

export function embed(value: string) {
  // Entries already have a 16 KiB serialized limit. Bound direct calls too.
  const words = value
    .slice(0, 16_384)
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ');
  const dimensions = vocabulary.flatMap((pattern, i) =>
    pattern.test(words) ? [i] : [],
  );
  return dimensions.map((dimension) => ({
    dimension,
    weight: 1 / Math.sqrt(dimensions.length),
  }));
}
