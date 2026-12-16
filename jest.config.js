module.exports = {
  preset: 'ts-jest',
  // b800: node, plus the tree-sitter runtime started before each test file (test/setup/languagesEnvironment.ts).
  testEnvironment: '<rootDir>/test/setup/languagesEnvironment.ts',
  // b1054: the built-in languages registered in each test file's own module registry, before it loads.
  setupFiles: ['<rootDir>/test/setup/registerLanguages.ts'],
  // Cap every run (also when a caller forgets --maxWorkers) and recycle bloated workers.
  maxWorkers: '50%',
  workerIdleMemoryLimit: '512MB',
  // Transpile only: type checking is done by `npm run typecheck` (tsc -p tsconfig.test.json).
  // ts-jest 29.4 deprecates the transform option isolatedModules; the tsconfig flag is the supported switch.
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
  },
  globalSetup: '<rootDir>/test/globalSetup.js',
  globalTeardown: '<rootDir>/test/globalTeardown.js',
  // LP-7 (b1060): the tests of each language pack live in its folder (packs/<id>/test).
  roots: ['<rootDir>/test', '<rootDir>/packs'],
  testMatch: ['**/*.test.ts'],
  modulePathIgnorePatterns: ['<rootDir>/test/fixtures', '<rootDir>/packs/[^/]+/dist'],
};
