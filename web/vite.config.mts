import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react-swc';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import https from 'node:https';
import { Duplex } from 'node:stream';

const __dirname = dirname(fileURLToPath(import.meta.url));

function cookieValue(header: string | undefined, name: string): string {
  if (!header) return '';
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(`${name}=`)) continue;
    try {
      return decodeURIComponent(trimmed.slice(name.length + 1));
    } catch {
      return '';
    }
  }
  return '';
}

function upstreamSocket(raw: string): { origin: string; hostname: string; port: number; secure: boolean; path: string } | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    return null;
  }
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  const port = Number(url.port || (secure ? 443 : 80));
  if (!url.hostname || !Number.isFinite(port)) return null;
  const origin = `${secure ? 'https' : 'http'}://${url.host}`;
  const path = url.pathname && url.pathname !== '/' ? url.pathname : '/api/v1/ws';
  return { origin, hostname: url.hostname, port, secure, path };
}

/** Dev only. The browser cannot set an auth header on a WebSocket, so this hop adds it. */
function browserSocketProxy(): Plugin {
  return {
    name: 'browser-lh-socket',
    configureServer(server) {
      server.httpServer?.on('upgrade', (req, socket, head) => {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (url.pathname !== '/browser-ws') return;
        const target = upstreamSocket(url.searchParams.get('upstream') || '');
        const duplex = socket as Duplex;
        duplex.on('error', () => undefined);
        if (!target) {
          duplex.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
          return;
        }
        const cookie = typeof req.headers.cookie === 'string' ? req.headers.cookie : '';
        const encoded = cookieValue(cookie, 'lh_browser_auth');
        let headerName = '';
        let headerValue = '';
        const split = encoded.indexOf('|');
        if (split > 0) {
          headerName = encoded.slice(0, split);
          headerValue = encoded.slice(split + 1);
        }
        const session = url.searchParams.get('session') || 'default';
        const path = `${target.path}?session=${encodeURIComponent(session)}`;
        const hostHeader = `${target.hostname}${target.port === 80 || target.port === 443 ? '' : `:${target.port}`}`;
        const transport = target.secure ? https : http;
        const upstream = transport.request({
          hostname: target.hostname,
          port: target.port,
          method: 'GET',
          path,
          headers: {
            Host: hostHeader,
            Upgrade: 'websocket',
            Connection: 'Upgrade',
            'Sec-WebSocket-Key': String(req.headers['sec-websocket-key'] || ''),
            'Sec-WebSocket-Version': String(req.headers['sec-websocket-version'] || '13'),
            Origin: target.origin,
            ...(headerName === 'Authorization' || headerName === 'X-API-Key' ? { [headerName]: headerValue } : {}),
          },
        });
        upstream.on('upgrade', (res, upSocket, upHead) => {
          const responseHead = [`HTTP/1.1 ${res.statusCode || 101} ${res.statusMessage || 'Switching Protocols'}`];
          for (const [name, value] of Object.entries(res.headers)) {
            if (value === undefined) continue;
            const printed = Array.isArray(value) ? value.join(', ') : value;
            responseHead.push(`${name}: ${printed}`);
          }
          responseHead.push('', '');
          duplex.write(responseHead.join('\r\n'));
          if (upHead.length) duplex.write(upHead);
          if (head.length) upSocket.write(head);
          // A dropped tunnel (ECONNRESET, ETIMEDOUT) must close this pair, not crash the dev server.
          upSocket.on('error', () => duplex.destroy());
          upSocket.pipe(duplex);
          duplex.pipe(upSocket);
        });
        upstream.on('error', () => duplex.destroy());
        upstream.on('response', (res) => {
          duplex.end(`HTTP/1.1 ${res.statusCode || 502} ${res.statusMessage || 'Bad Gateway'}\r\nConnection: close\r\n\r\n`);
          res.resume();
        });
        upstream.end();
      });
    },
  };
}

export default defineConfig({
  // Relative base keeps packaged loads working. Dev still serves on loopback only.
  base: process.env.LH_GUI_BASE || './',
  plugins: [react(), browserSocketProxy()],
  server: {
    port: 5173,
    strictPort: false,
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:9090',
        changeOrigin: true,
        ws: true,
      },
      '/lh-api': {
        target: 'http://127.0.0.1:9090',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/lh-api/, '/api'),
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
});
