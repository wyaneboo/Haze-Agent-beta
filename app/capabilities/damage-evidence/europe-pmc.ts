export const pmcArchiveHost = 'pmc-oa-opendata.s3.amazonaws.com';

/** Check the original spelling before URL parsing can normalise path segments. */
export function europePmcId(url: string) {
  return /^https:\/\/www\.ebi\.ac\.uk\/europepmc\/webservices\/rest\/(PMC[1-9]\d{0,11})\/fullTextXML$/.exec(
    url,
  )?.[1];
}

const keyTerms =
  /\b(?:interventions?|prevention|mitigation|restor\w*|avoid\w*|reduc\w*|implemented|provided|offered|tested|evaluated|installed|filtration|respirators?|masks?|N95|HEPA|purifiers?|advisories|policy)\b/i;
const escapes: Record<string, string> = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
};

function decode(text: string) {
  // Only the five predefined XML escapes and Unicode character references.
  return text.replace(
    /&(amp|quot|apos|lt|gt|#x[\da-fA-F]{1,6}|#\d{1,7});|&/g,
    (_, key?: string) => {
      if (!key) throw new Error('Unknown entity');
      return (
        escapes[key] ??
        String.fromCodePoint(Number(key.slice(1).replace(/^x/, '0x')))
      );
    },
  );
}

type Passage = { index: number; text: string };

/** Read a narrow subset of JATS. No XML resolver, document links, entities,
 * XInclude or stylesheets are executed. A public JATS DTD is inert metadata. */
function passages(id: string, xml: string, version?: string) {
  let articleId = false,
    articleVersion = false;
  const stack: string[] = [];
  const outcomes: Passage[] = [],
    priority: Passage[] = [],
    other: Passage[] = [];
  let title = '',
    abstract = '',
    paragraphs = 0,
    roots = 0,
    bodies = 0;
  let block: { depth: number; name: string; text: string } | undefined;
  const token = /[^<]+|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<[^<>]{1,32768}>/y;
  let pos = 0;
  while (pos < xml.length) {
    token.lastIndex = pos;
    const part = token.exec(xml)?.[0];
    if (!part) return;
    pos = token.lastIndex;
    if (!part.startsWith('<')) {
      if (!stack.length && part.trim()) return;
      if (block) block.text += decode(part);
      continue;
    }
    if (part.startsWith('<!--') || part.startsWith('<?')) continue;
    if (
      !roots &&
      /^<!DOCTYPE\s+article\s+PUBLIC\s+"[^"[\]]+"\s+"[\w.-]+\.dtd"\s*>$/.test(
        part,
      )
    )
      continue;
    if (part.startsWith('</')) {
      if (part.slice(2, -1).trimEnd() !== stack.at(-1)) return;
      if (block?.depth === stack.length) {
        const text = block.text.replace(/\s+/g, ' ').trim();
        if (block.name === 'pmcid-ver') {
          if (articleVersion || text !== version) return;
          articleVersion = true;
        } else if (block.name === 'article-id') {
          if (text.replace(/^PMC/, '') !== id.slice(3)) return;
          articleId = true;
        } else if (block.name === 'article-title') title ||= text.slice(0, 800);
        else if (block.name === 'abstract') abstract ||= text.slice(0, 3000);
        else if (/\p{L}/u.test(text)) {
          const local = text.search(/\bMalaysian?\b/i);
          const measured =
            local >= 0 &&
            /\d/.test(text) &&
            /\b(?:deaths?|mortality|admissions?|workdays?|health (?:effects|impacts|costs)|DALYs?)\b/i.test(
              text,
            );
          const index = measured ? local : text.search(keyTerms);
          const selected = measured ? outcomes : index < 0 ? other : priority;
          const start = Math.max(0, index - 500);
          if (selected.length < 24)
            selected.push({
              index: paragraphs,
              text: text.slice(start, start + 3000),
            });
        }
        block = undefined;
      }
      stack.pop();
      continue;
    }
    const name = /^<([A-Za-z_:][\w:.-]*)(?=[\s/>])/.exec(part)?.[1];
    if (!name || stack.length >= 128) return;
    if (!stack.length && (name !== 'article' || ++roots > 1)) return;
    if (stack.length === 1 && name === 'body' && ++bodies > 1) return;
    if (part.endsWith('/>')) continue;
    stack.push(name);
    if (block) {
      if (name === 'p' || name === 'title') block.text += ' ';
      continue;
    }
    if (
      version &&
      name === 'article-id' &&
      stack.length === 4 &&
      stack[1] === 'front' &&
      stack[2] === 'article-meta' &&
      /\spub-id-type\s*=\s*["']pmcid-ver["']/.test(part)
    ) {
      block = { depth: stack.length, name: 'pmcid-ver', text: '' };
      continue;
    }
    if (stack[1] === 'body' && name === 'p') paragraphs++;
    else if (
      stack[1] !== 'front' ||
      stack[2] !== 'article-meta' ||
      !(
        name === 'article-title' ||
        name === 'abstract' ||
        (name === 'article-id' &&
          /\spub-id-type\s*=\s*["']pmc(?:id)?["']/.test(part))
      )
    )
      continue;
    if (version && name === 'article-id' && stack.length !== 4) return;
    block = { depth: stack.length, name, text: '' };
  }
  if (stack.length || (!outcomes.length && !priority.length && !other.length))
    return;
  if (version && (!articleId || !articleVersion)) return;
  let text = [title, abstract].filter(Boolean).join('\n');
  const indices: number[] = [];
  // Interleave results and mechanisms to keep either from crowding out the other.
  const selected = Array.from(
    { length: Math.max(outcomes.length, priority.length) },
    (_, i) => [outcomes[i], priority[i]],
  ).flat();
  for (const paragraph of [...selected, ...other]) {
    if (!paragraph) continue;
    if (text.length >= 11998 || indices.length === 24) break;
    text = (text + '\n' + paragraph.text).trimStart().slice(0, 12000);
    indices.push(paragraph.index);
  }
  return {
    text,
    locator:
      (version ? 'NCBI PMC Open Data ' + version : 'Europe PMC ' + id) +
      ' JATS v2, article title and abstract when available, body paragraph numbers ' +
      indices.join(', ') +
      ' (bounded passages)',
  };
}

export function normalizeEuropePmc(
  id: string,
  raw: Uint8Array,
  version?: string,
) {
  try {
    const excerpt = passages(
      id,
      new TextDecoder('utf-8', { fatal: true }).decode(raw),
      version,
    );
    if (excerpt) return { values: [], gaps: [], excerpt };
  } catch {
    // Invalid UTF-8 or entity text cannot stand in for the original article.
  }
  return {
    values: [],
    gaps: [
      'Europe PMC returned no usable matching full-text article body. Check the retained original before assessing health effects.',
    ],
    excerpt: null,
  };
}
