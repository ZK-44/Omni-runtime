const { startServer } = require("./server");
const { createRuntimeDependencies } = require("./runtime-dependencies");

async function main() {
  const dependencies = await createRuntimeDependencies();
  const server = await startServer({
    port: Number(process.env.PORT || 3000),
    dependencies,
  });
  const address = server.address();
  process.stdout.write(`API listening on port ${address.port}\n`);

  const shutdown = async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    if (dependencies && typeof dependencies.close === "function") {
      await dependencies.close();
    }
  };

  process.once("SIGINT", () => {
    shutdown().finally(() => process.exit(0));
  });
  process.once("SIGTERM", () => {
    shutdown().finally(() => process.exit(0));
  });
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exit(1);
});
