import { expect, it } from 'vitest';
import {
  defaults,
  iso,
  type Activity,
} from '../../app/capabilities/research/policy.js';
import {
  objectiveFor,
  scheduleNext,
} from '../../app/capabilities/research/scheduler.js';

it.each([0, 5000])(
  'runs every coincident check with %d ms jobs',
  (duration) => {
    const objective = objectiveFor('Malaysia', 'mortality', 0, 'autonomous');
    const settings = { ...defaults, adaptive: false };
    scheduleNext(objective, settings, 0, false);
    const completed: Activity[] = [];
    while (
      Date.parse(objective.next_due!) <= 86400000 &&
      completed.length < 200
    ) {
      const time = Date.parse(objective.next_due!) + duration;
      completed.push(objective.reason.split(' ')[1] as Activity);
      scheduleNext(objective, settings, time, false);
    }
    expect(
      completed.filter((activity) => activity === 'literature'),
    ).toHaveLength(duration ? 3 : 4);
    expect(
      completed.filter((activity) => activity === 'reassessment'),
    ).toHaveLength(1);
    expect(completed).toContain('discovery');
    expect(completed).toContain('news');
  },
);

it('keeps overdue and imminent checks when changed evidence shortens future intervals', () => {
  const objective = objectiveFor('Malaysia', 'mortality', 0, 'autonomous');
  objective.schedule = {
    news: iso(500),
    discovery: iso(600),
    literature: iso(1200),
    reassessment: iso(86400000),
  };
  objective.trigger_code = 'news';
  objective.reason = 'Watch the news';
  scheduleNext(objective, defaults, 1000, true);
  expect(objective.schedule).toEqual({
    news: iso(301000),
    discovery: iso(600),
    literature: iso(1200),
    reassessment: iso(43201000),
  });
  expect(objective.next_due).toBe(iso(600));
  expect(objective.trigger_code).toBe('discovery');
});
