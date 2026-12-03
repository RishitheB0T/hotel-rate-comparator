import { config } from '../config';
import { createApp } from './app';

const app = createApp({ suppliers: config.suppliers });

const server = app.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port}`);
  console.log(`Mock suppliers at http://localhost:${config.port}/supplierA/hotels and /supplierB/hotels`);
});

const shutdown = () => server.close(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
