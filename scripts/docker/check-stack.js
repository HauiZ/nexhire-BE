const { connect } = require('node:net');

function checkPort(port) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.end();
      resolve();
    });
    socket.setTimeout(3000, () => socket.destroy(new Error(`Port ${port} timed out`)));
    socket.once('error', reject);
  });
}

async function checkHttp(path, type) {
  const response = await fetch(`http://127.0.0.1:5173${path}`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok || !response.headers.get('content-type')?.includes(type)) {
    throw new Error(`Unexpected response for ${path}: ${response.status}`);
  }
}

Promise.all([
  ...Array.from({ length: 10 }, (_, index) => checkPort(3000 + index)),
  checkHttp('/', 'text/html'),
  checkHttp('/api/v1/health', 'application/json'),
]).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
