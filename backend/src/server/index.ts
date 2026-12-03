import { Client, Connection } from '@temporalio/client';
import { config } from '../config';
import { createApp } from './app';
import { TemporalHotelSearchService } from './search-service';

// Lazy: the API starts even if Temporal is not up yet; searches return 503 until it is.
const connection = Connection.lazy({ address: config.temporal.address });
const client = new Client({ connection, namespace: config.temporal.namespace });

const app = createApp({
  searchService: new TemporalHotelSearchService(client, config.temporal.taskQueue),
  allowSimulation: config.allowSimulation,
  suppliers: config.suppliers,
});

const server = app.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port}`);
  console.log(`Mock suppliers at http://localhost:${config.port}/supplierA/hotels and /supplierB/hotels`);
});

const shutdown = () => {
  server.close(() => {
    connection.close().finally(() => process.exit(0));
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
