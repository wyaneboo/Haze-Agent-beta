import { useId, useState } from 'react';
import { Link } from 'react-router';
import type { ArtifactRef } from '../../../../app/contracts/artifacts.ts';
import { peatlandPairsSchema } from '../../../../app/contracts/peatland-review.ts';
import { agentService } from '../../services/agents/index.ts';
import { Button } from '../../shared/ui/Button.tsx';
import { sourceImportFromFile } from '../chat/SourceImport.tsx';
import {
  problem,
  startPairedUpdate,
  when,
  type InvestigationDetail,
} from './research-api.ts';
import s from './Research.module.css';

function eligibleReport(detail: InvestigationDetail) {
  if (detail.current && detail.paired_update && !detail.assessment?.synthetic)
    return detail.assessment?.peatland;
}

export async function preparePairedUpdate(
  detail: InvestigationDetail,
  file: File,
) {
  const report = eligibleReport(detail);
  if (!report)
    throw new Error('Open the current comparison to update its evidence.');
  const upload = await sourceImportFromFile(file);
  if (upload.media_type !== 'application/json')
    throw new Error('Choose a JSON file of paired model results.');
  let content: unknown;
  try {
    content = JSON.parse(await file.text());
  } catch {
    throw new Error('Choose a valid JSON file of paired model results.');
  }
  const parsed = peatlandPairsSchema.safeParse(content);
  if (!parsed.success)
    throw new Error(
      'Check the paired results format and supply at least two unique draws in 2015 USD.',
    );
  const data = parsed.data;
  const pin = detail.assessment?.sources.find(
    (item) => item.id === report.sourceIds.study,
  )?.rawHash;
  if (pin && data.study_sha256 !== pin)
    throw new Error('The paired results refer to a different study.');
  const issued = Date.parse(data.issued_at);
  if (issued > Date.now())
    throw new Error('The issue date cannot be in the future.');
  if (
    report.paired?.state === 'reported' &&
    issued <= Date.parse(report.paired.issuedAt)
  )
    throw new Error(
      'Choose paired results with a later issue date than the previous release.',
    );

  // A retry of this selection must reuse both operation keys and any saved file.
  const importKey = crypto.randomUUID();
  const updateKey = crypto.randomUUID();
  let source: ArtifactRef | undefined;
  return {
    count: data.draws.length,
    issuedAt: data.issued_at,
    async send() {
      if (!source) {
        if (!agentService.importSource)
          throw new Error('File import is unavailable. Try again later.');
        const { id, version, sha256 } = await agentService.importSource(
          upload,
          importKey,
        );
        source = { id, version, sha256 };
      }
      return startPairedUpdate(detail, source, updateKey);
    },
  };
}

export function PairedEvidence({ detail }: { detail: InvestigationDetail }) {
  const id = useId();
  const [upload, setUpload] =
    useState<Awaited<ReturnType<typeof preparePairedUpdate>>>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [task, setTask] = useState<string>();

  async function select(file?: File) {
    setError(undefined);
    setUpload(undefined);
    if (!file) return;
    setPending(true);
    try {
      setUpload(await preparePairedUpdate(detail, file));
    } catch (reason) {
      setError(problem(reason));
    } finally {
      setPending(false);
    }
  }

  async function submit() {
    if (!upload || pending) return;
    setError(undefined);
    setPending(true);
    try {
      setTask(await upload.send());
    } catch (reason) {
      setError(problem(reason));
    } finally {
      setPending(false);
    }
  }

  if (task)
    return (
      <p role="status">
        Reassessment started.{' '}
        <Link to={'/manager/' + encodeURIComponent(task)}>
          Open reassessment in Manager
        </Link>
      </p>
    );
  if (!eligibleReport(detail)) return null;
  return (
    <details>
      <summary>Update paired evidence</summary>
      <div className={s.stack}>
        <p>
          Starting a reassessment saves this file and rechecks the same question
          with the new draws. The previous assessment stays in history. These
          results cannot qualify an intervention or change the published
          estimate.
        </p>
        <p className={s.note} id={id + '-help'}>
          Choose one public JSON file up to 1 MiB. Each pair must compare the
          baseline and remaining damage from the same model draw in 2015 USD.
        </p>
        <label htmlFor={id}>Paired model results (JSON)</label>
        <input
          type="file"
          id={id}
          aria-describedby={id + '-help'}
          accept=".json,application/json"
          style={{ width: '100%', minWidth: 0 }}
          disabled={pending}
          onChange={(event) => void select(event.currentTarget.files?.[0])}
        />
        {upload && (
          <p role="status">
            {upload.count} paired draws issued {when(upload.issuedAt)}
          </p>
        )}
        {error && (
          <p role="alert" className={s.error}>
            {error}
          </p>
        )}
        <div className={s.row}>
          <Button
            aria-describedby={id + '-provider'}
            disabled={!upload || pending}
            onClick={() => void submit()}
          >
            Start reassessment
          </Button>
          <span id={id + '-provider'} className={s.note}>
            Live tasks may use model providers.
          </span>
          {pending && (
            <span role="status">
              {upload ? 'Submitting…' : 'Checking file…'}
            </span>
          )}
        </div>
      </div>
    </details>
  );
}
