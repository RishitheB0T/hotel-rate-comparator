import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { bundleWorkflowCode } from '@temporalio/worker';

/**
 * Bundles the workflow code once, before any test file runs.
 *
 * This has to happen here (in plain Node) rather than inside a test: the Temporal
 * bundler is loaded with a dynamic import(), which Jest's test sandbox does not allow.
 */
export default async function globalSetup(): Promise<void> {
  const { code } = await bundleWorkflowCode({
    workflowsPath: path.resolve(__dirname, '../src/temporal/workflows.ts'),
    logger: { log() {}, trace() {}, debug() {}, info() {}, warn() {}, error() {} },
  });
  const codePath = path.join(os.tmpdir(), `hotel-search-workflows-${process.pid}.js`);
  await writeFile(codePath, code);
  process.env.WORKFLOW_BUNDLE_PATH = codePath;
}
