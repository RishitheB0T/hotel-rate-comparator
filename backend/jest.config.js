/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }],
  },
  globalSetup: '<rootDir>/test/global-setup.ts',
  // Workflow tests start a local Temporal dev server, which can take a few seconds.
  testTimeout: 30_000,
  collectCoverageFrom: ['src/**/*.ts', '!src/server/index.ts', '!src/temporal/worker.ts'],
};
