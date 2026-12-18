import { expect, it } from 'vitest';
import {
  authorisesResearch,
  isResearchQuestion,
  isSourceRestricted,
} from '../../app/capabilities/research/policy.js';

it.each(['Choose the maximum', 'Maximise', 'Maximize'])(
  'routes the direct historical instruction “%s damage reduction” while keeping source controls',
  (command) => {
    const question =
      command +
      ' damage reduction for health losses from haze in Malaysia in 2015.';
    expect(isResearchQuestion(question)).toBe(true);
    expect(authorisesResearch(question)).toBe(true);
    expect(authorisesResearch(question.replace('2015', 'the future'))).toBe(
      false,
    );
    expect(authorisesResearch(question + ' Use only my files.')).toBe(false);
    expect(authorisesResearch(question + ' No web searches.')).toBe(false);
    expect(isResearchQuestion('Choose the maximum damage reduction.')).toBe(
      false,
    );
  },
);

it.each([
  'Estimate haze mortality using only my data.',
  'Estimate haze mortality using solely our data.',
  'Estimate haze mortality using only our inputs.',
  'Estimate haze mortality from solely my inputs.',
  'Estimate haze mortality using our inputs only.',
  'Estimate haze mortality. Only use my reports.',
  'Estimate haze mortality using solely our reports.',
  'Estimate haze mortality using only our evidence.',
  'Estimate haze mortality based solely on my evidence.',
  'Estimate haze mortality. Do not send anything online.',
  'Estimate haze mortality. Don’t send our reports to external services.',
  'Estimate haze mortality without sending my data over the internet.',
  'Estimate haze mortality. Never upload these files.',
  'Estimate haze mortality using my files only',
  'Estimate haze mortality from the attached file only',
  'Estimate haze mortality. Do not access the internet.',
  'Estimate haze mortality without any web searches',
  'Estimate haze mortality. Don’t browse the web.',
  'Estimate haze mortality. No internet access.',
  'Estimate haze mortality. Never use the network.',
  'Estimate haze mortality using only my documents.',
  'Estimate haze mortality with the uploaded data alone.',
  'Estimate haze mortality. Only use my saved reports.',
  'Estimate haze mortality from local files exclusively.',
  'Estimate haze mortality offline',
  'Estimate haze mortality. LOCAL-ONLY.',
  'Estimate haze mortality. Do not\nuse external sources.',
  'Estimate haze mortality. Avoid searching online.',
  'Estimate haze mortality. No web search.',
])(
  'honours source restrictions for direct and chat admission in “%s”',
  (question) => {
    expect(isResearchQuestion(question)).toBe(false);
    expect(isSourceRestricted(question)).toBe(true);
  },
);

it.each([
  'How could Klang have reduced the workdays lost to haze in September 2019 by at least 10%?',
  'Estimate haze mortality',
  'Estimate haze mortality only in Klang',
  'Estimate haze mortality using public web sources',
  'Estimate haze mortality using my files and the latest external evidence',
  'Estimate haze mortality using only reports from public websites.',
  'Estimate haze mortality using my data and published evidence.',
  'Estimate the impact of haze on income without reducing working hours',
])(
  'keeps an unrestricted historical investigation eligible in “%s”',
  (question) => {
    expect(isResearchQuestion(question)).toBe(true);
    expect(isSourceRestricted(question)).toBe(false);
  },
);

it('distinguishes an ordinary editing request from an explicit source restriction', () => {
  const question = 'Summarize the haze mortality estimate';
  expect(isResearchQuestion(question)).toBe(false);
  expect(isSourceRestricted(question)).toBe(false);
});
