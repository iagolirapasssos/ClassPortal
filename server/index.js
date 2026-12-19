'use strict';

const config = require('./config');
const { createApp } = require('./app');

async function main() {
  const { app, store } = createApp(config);
  await store.init();

  const server = app.listen(config.port, config.host, () => {
    const shown = config.host === '0.0.0.0' ? 'localhost' : config.host;
    console.log(`ClassPortal rodando em http://${shown}:${config.port} (dados em ${config.dataDir})`);
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let closing = false;
  function shutdown(signal) {
    if (closing) return;
    closing = true;
    console.log(`${signal} recebido, encerrando...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('Falha ao iniciar o ClassPortal:', err);
  process.exit(1);
});
