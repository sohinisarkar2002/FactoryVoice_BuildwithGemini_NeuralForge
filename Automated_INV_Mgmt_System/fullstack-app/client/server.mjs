import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';

const root = resolve('dist');
const indexFile = resolve(root, 'index.html');
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const server = createServer((request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url || '/', 'http://localhost').pathname);
  } catch {
    response.writeHead(400).end();
    return;
  }

  let file = resolve(root, `.${pathname}`);
  if (file !== root && !file.startsWith(`${root}${sep}`)) {
    response.writeHead(404).end();
    return;
  }

  if (existsSync(file) && statSync(file).isDirectory()) {
    file = resolve(file, 'index.html');
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    file = indexFile;
  }
  if (!existsSync(file)) {
    response.writeHead(503).end('Frontend build is missing.');
    return;
  }

  response.writeHead(200, {
    'Cache-Control': file === indexFile ? 'no-cache' : 'public, max-age=3600',
    'Content-Type': contentTypes[extname(file)] || 'application/octet-stream',
  });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  createReadStream(file).pipe(response);
});

server.listen(Number(process.env.PORT || 8080), '0.0.0.0');
