import { NativeConnection, Worker } from '@temporalio/worker';
import { config } from '../config';
import { createActivities } from './activities';

async function main(): Promise<void> {
  const connection = await NativeConnection.connect({ address: config.temporal.address });

  try {
    const worker = await Worker.create({
      connection,
      namespace: config.temporal.namespace,
      taskQueue: config.temporal.taskQueue,
      workflowsPath: require.resolve('./workflows'),
      activities: createActivities({ supplierBaseUrl: config.supplierBaseUrl }),
    });

    console.log(
      `Worker polling task queue "${config.temporal.taskQueue}" on ${config.temporal.address}; suppliers at ${config.supplierBaseUrl}`,
    );
    // Runs until SIGINT/SIGTERM, then shuts down gracefully.
    await worker.run();
  } finally {
    await connection.close();
  }
}

main().catch((err) => {
  console.error('Worker failed', err);
  process.exit(1);
});
