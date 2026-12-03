import { accessSync, constants } from 'node:fs';
import path from 'node:path';
import type { Logger } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, WorkflowBundlePath } from '@temporalio/worker';

/** Logger that drops everything, to keep test output readable. */
export const silentLogger: Logger = {
  log: () => undefined,
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/**
 * Finds a Temporal CLI to run the local test server with:
 * 1. TEMPORAL_CLI_PATH, if set
 * 2. `temporal` on the PATH (e.g. installed with `brew install temporal`)
 * 3. otherwise the SDK downloads one on first use
 */
function findTemporalCli(): string | undefined {
  if (process.env.TEMPORAL_CLI_PATH) return process.env.TEMPORAL_CLI_PATH;
  const binary = process.platform === 'win32' ? 'temporal.exe' : 'temporal';
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const candidate = path.join(dir, binary);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // not here
    }
  }
  return undefined;
}

/** Starts a real (in-process) Temporal dev server for the tests in one file. */
export async function createTestEnv(): Promise<TestWorkflowEnvironment> {
  try {
    // Failures are expected in these tests (that is the point), so only show real errors.
    // Set TEST_LOG_LEVEL=INFO to see what the workflows and activities are doing.
    const level = (process.env.TEST_LOG_LEVEL ?? 'ERROR') as 'ERROR';
    Runtime.install({
      logger: new DefaultLogger(level),
      telemetryOptions: { logging: { filter: { core: level, other: level } } },
    });
  } catch {
    // Runtime already installed by another test in this process.
  }

  const cli = findTemporalCli();
  return TestWorkflowEnvironment.createLocal(
    cli ? { server: { executable: { type: 'existing-path', path: cli } } } : undefined,
  );
}

/** The workflow code, bundled once by test/global-setup.ts. */
export function workflowBundle(): WorkflowBundlePath {
  const codePath = process.env.WORKFLOW_BUNDLE_PATH;
  if (!codePath) throw new Error('WORKFLOW_BUNDLE_PATH is not set; run the tests through Jest (see jest.config.js)');
  return { codePath };
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
