const { createApp } = require("./app");

function startServer({ port = 3000, dependencies } = {}) {
  const server = createApp(dependencies);
  return new Promise((resolve) => {
    server.listen(port, () => resolve(server));
  });
}

module.exports = {
  startServer,
};
