import type { TaskRecord } from '../../../contracts/tasks.js';
import type { CandidateResult } from '../assessment.js';
import type { LibraryEntry } from '../library.js';
import type { Investigation } from '../repository.js';

function describe(c: CandidateResult, unit: string, simulation: boolean) {
  const outcome = simulation
    ? `worst remaining ${c.worstRemaining} ${unit}`
    : `${c.avoided} ${unit} avoided`;
  return `${c.name} (${c.id} v${c.version}), ${outcome}, ${c.passes}/${c.cases.length} met target`;
}

function role(name: string, group: string[]) {
  return name + (group.length > 1 ? ' (' + group.length + ' tied)' : '');
}

// The scheduler reads 450 characters. Keep the complete name and version
// together, or point to the investigation for the rest of the list.
function compact(
  header: string,
  labels: { role: string; description: string }[],
) {
  const lines = labels.map(
    ({ role, description }) => role + ' · ' + description,
  );
  const full = [header, ...lines].join('. ');
  if (full.length <= 450) return full;
  const more = '. Open investigation for all options.';
  let shown = header;
  for (const line of lines) {
    const next = shown + '. ' + line;
    if (next.length + more.length > 450) break;
    shown = next;
  }
  if (shown === header && labels[0]) shown += '. ' + labels[0].role;
  return shown + more;
}

export function planSummaries(
  summary: LibraryEntry,
  item: Investigation,
  task: TaskRecord,
): LibraryEntry[] {
  const result = item.assessment;
  if (
    !result?.manifest ||
    !result.baseline ||
    result.synthetic !== (task.mode === 'fixture') ||
    result.synthetic !== summary.synthetic
  )
    return [];
  const {
    manifest,
    baseline,
    unit,
    targetPercent,
    tolerancePercent,
    status,
    highestPotential,
    mostRobust,
    bestShortfall,
    input,
  } = result;
  const held = new Set(
    result.objections
      .filter((o) => o.state !== 'resolved')
      .map((o) => o.candidate),
  );
  const checked = result.candidates.filter(
    (c) =>
      c.independentlyChecked &&
      !held.has(c.id) &&
      c.remaining !== null &&
      c.avoided !== null &&
      c.worstRemaining !== null &&
      c.cases.length === result.caseCount &&
      !c.unresolved,
  );
  const heldCount = result.candidates.length - checked.length;
  const ranked = checked.filter(
    (c) =>
      status === 'provisional' &&
      c.centralMet &&
      (highestPotential.includes(c.id) ||
        (c.robust && mostRobust.includes(c.id))),
  );
  const leaders =
    status === 'shortfall'
      ? checked.filter(
          (c) => c.centralMet === false && bestShortfall.includes(c.id),
        )
      : ranked;
  const unconfirmed =
    !leaders.length && (status === 'provisional' || status === 'shortfall');
  const header = [
    ...(!item.current || summary.staleReason ? ['Historical'] : []),
    ...(result.synthetic ? ['Synthetic'] : []),
    (unconfirmed ? 'held' : status) + ' model only',
    'Target ' + (result.targetRelation ? '>' : '') + targetPercent + '%',
    ...(input.budgetMYR === undefined
      ? []
      : ['Budget ≤ MYR ' + input.budgetMYR]),
    ...(heldCount ? [heldCount + ' held'] : []),
  ].join(' · ');
  function entry(kind: 'plan' | 'simulation'): LibraryEntry {
    const simulation = kind === 'simulation';
    const labels = leaders.map((c) => {
      const roles: string[] = [];
      if (status === 'shortfall')
        roles.push(role('Best shortfall', bestShortfall));
      else {
        if (highestPotential.includes(c.id))
          roles.push(role('Highest potential', highestPotential));
        if (c.robust && mostRobust.includes(c.id))
          roles.push(role('Most robust', mostRobust));
      }
      return {
        role: roles.join(' and '),
        description: describe(c, unit, simulation),
      };
    });
    const method = simulation
      ? `. ${manifest.method}. Stress tests allow ${tolerancePercent}% misses and give no probability estimate`
      : `. Baseline ${baseline} ${unit}`;
    return {
      ...summary,
      ...(unconfirmed && item.current
        ? { status: 'held', verification: ['held'] }
        : {}),
      kind,
      version: 1,
      id: item.id + '/' + kind,
      keywords: [
        input.question.slice(0, 340),
        ...leaders.map((c) => item.id + '/' + c.id + '@' + c.version),
      ],
      summary: compact(header + method, labels),
    };
  }
  const rows = [entry('simulation')];
  if (ranked.length) rows.push(entry('plan'));
  return rows;
}
