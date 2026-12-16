import { runCli } from './helpers/runCli';
import { tmpDir, makeTree } from './helpers/tmp';

// P6-T3 (d): `check --fail-on` used to read the raw `opts.failOn` CLI flag directly, ignoring the
// merged `cliConfig.failOn` that `loadConfig` builds from `.c4pmrc.json` (file < env < CLI
// precedence). This builds a temp repo with a `.c4` plan that produces a critical `missing-code`
// finding (a component with status 'done' whose link points at a file that doesn't exist on disk),
// and runs `check` through the real CLI via ts-node, matching this project's existing CLI test
// convention (see test/cli-phase4.test.ts).

function buildTempRepo(withConfig: boolean): string {
  return makeTree(tmpDir('c4pm-failon-'), {
    'src/architecture.c4': `specification {
  element system
  element container
  element component
}

model {
  app = system 'App' {
    api = container 'API' { technology 'Node' }
  }
}
`,
    'src/feature.c4': `model {
  extend app.api {
    missing = component 'Missing Feature' {
      technology 'TypeScript'
      link ./does-not-exist.ts 'Entrypoint'
      metadata {
        status 'done'
      }
    }
  }
}
`,
    'src/index.ts': 'export const x = 1;\n',
    ...(withConfig ? { '.c4pmrc.json': JSON.stringify({ failOn: 'critical' }, null, 2) } : {}),
  });
}

const runCheck = (repo: string) => runCli(['check', '--repo', repo]);

describe('CLI check --fail-on reads merged config, not just the raw flag', () => {
  it('exits 1 when .c4pmrc.json sets failOn: critical, even with no --fail-on flag', () => {
    const result = runCheck(buildTempRepo(true));
    expect(result.stdout).toContain('missing-code');
    expect(result.status).toBe(1);
  });

  it('exits 0 with no config file and no --fail-on flag (unchanged default)', () => {
    const result = runCheck(buildTempRepo(false));
    expect(result.stdout).toContain('missing-code');
    expect(result.status).toBe(0);
  });
});
