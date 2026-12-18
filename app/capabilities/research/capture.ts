import type { Artifact } from '../../contracts/artifacts.js';
import { contractHash } from '../../contracts/json.js';

/** Acquisition returns a tool response. Maintenance stores the capture directly. */
export function captureId(artifact: { content: unknown }): string | undefined {
  const { content } = artifact;
  if (!content || typeof content !== 'object' || Array.isArray(content)) return;
  const capture = 'capture' in content ? content.capture : content;
  if (
    capture &&
    typeof capture === 'object' &&
    !Array.isArray(capture) &&
    'capture_id' in capture &&
    typeof capture.capture_id === 'string' &&
    capture.capture_id.trim()
  )
    return capture.capture_id;
}

/** Capture IDs bind request, source bytes and parser. Attempt IDs change on every fetch. */
export function captureFingerprint(
  artifacts: readonly Pick<Artifact, 'kind' | 'content' | 'sha256'>[],
) {
  const versions = new Set<string>();
  for (const artifact of artifacts) {
    if (artifact.kind !== 'damage.evidence.capture') continue;
    versions.add(captureId(artifact) ?? artifact.sha256);
  }
  return contractHash([...versions].sort());
}
