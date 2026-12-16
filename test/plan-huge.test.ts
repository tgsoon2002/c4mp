import { parseC4, parsePlanTexts } from '../src/plan/parser';

// b1106: a plan with more than ~121,000 elements made every command exit 1 with 'Maximum call stack size exceeded':
// the parser appended element lists with push(...list), one argument per element. Fixture generated here
// (the stress repro r04: one system with N containers).

const hugePlan = (n: number) => {
  const lines = ['model {', "  s = system 'S' {"];
  for (let i = 0; i < n; i++) lines.push(`    e${i} = container 'E'`);
  lines.push('  }', '}');
  return lines.join('\n') + '\n';
};

describe('b1106: a plan with 130,000 elements', () => {
  const text = hugePlan(130_000);

  it('parseC4 reads every element', () => {
    const res = parseC4(text, 'huge.c4');
    expect(res.issues).toEqual([]);
    expect(res.elements).toHaveLength(130_001);
  });

  it('parsePlanTexts reads every element of two files', () => {
    const plan = parsePlanTexts('/repo', new Map([['a.c4', text], ['b.c4', "model {\n  t = system 'T'\n}\n"]]));
    expect(plan.elements).toHaveLength(130_002);
    expect(plan.issues).toEqual([]);
  });
});
