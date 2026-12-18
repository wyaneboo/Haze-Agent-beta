import { z } from 'zod';

/** Network research requires a task opt-in in addition to an assignment grant. */
export const EVIDENCE_RESEARCH_TOOL_IDS = [
  'haze-web-search',
  'haze-captured-excerpt',
  'haze-damage-evidence-plan',
  'haze-damage-data-acquire',
  'haze-damage-document-acquire',
] as const;
export const evidenceResearchToolIdSchema = z.enum(EVIDENCE_RESEARCH_TOOL_IDS);

/** Explicit limits on sources take precedence over research intent. */
export function isSourceRestricted(text: string): boolean {
  const normalized = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[\s\p{Dash_Punctuation}]+/gu, ' ');
  return (
    /\b(?:offline|off line|local only|locally only|stay (?:local|off (?:the )?(?:internet|web|network))|keep (?:this|it|everything) local)\b/.test(
      normalized,
    ) ||
    /\b(?:no|not|don't|never|without|avoid|cannot|can't|mustn't|refrain from)\b[^.!?\n]{0,80}\b(?:internet|network|brows\w*|search\w*|online|web|external|outside|remote|third party|public sources?|look(?:ing)? up)\b/.test(
      normalized,
    ) ||
    /\b(?:web|online|internet|external|remote|outside|network|browsing|search)\b[^.!?\n]{0,40}\b(?:forbidden|disabled|prohibited|not allowed|off limits|not permitted)\b/.test(
      normalized,
    ) ||
    /\b(?:data|files?|reports?|sources?|evidence|documents?) (?:i|we) (?:have )?(?:provided|uploaded|attached|shared) (?:only|alone|exclusively|solely)\b/.test(
      normalized,
    ) ||
    /\b(?:do not|don't|must not|never|without|avoid) (?:send(?:ing)?|upload(?:ing)?|transmit(?:ting)?|shar(?:e|ing))\b/.test(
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

export function restrictedSources(request: {
  objective: string;
  constraints: string[];
}) {
  return (
    isSourceRestricted(request.objective) ||
    request.constraints.some(isSourceRestricted)
  );
}

export function evidenceResearchToolGranted(
  request: { scope?: unknown; evidence_tools?: readonly string[] | undefined },
  tool: string,
): boolean {
  if (!(EVIDENCE_RESEARCH_TOOL_IDS as readonly string[]).includes(tool))
    return true;
  const scope = request.scope;
  return (
    request.evidence_tools?.includes(tool) === true ||
    (typeof scope === 'object' &&
      scope !== null &&
      'capability' in scope &&
      scope.capability === 'damage-evidence-research')
  );
}
