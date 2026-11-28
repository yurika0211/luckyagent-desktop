import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react-swc';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import https from 'node:https';
import { Duplex } from 'node:stream';
import type { Socket } from 'node:net';
import tls from 'node:tls';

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

function ipv4InCidr(host: string, cidr: string): boolean {
  const [base, bitsRaw] = cidr.split('/');
  const toInt = (ip: string) => ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host) || !/^\d+\.\d+\.\d+\.\d+$/.test(base)) return false;
  const bits = Number(bitsRaw);
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (toInt(host) & mask) === (toInt(base) & mask);
}

/** The proxy from https_proxy / http_proxy for this host, unless no_proxy matches. */
function proxyFor(hostname: string, secure: boolean): { hostname: string; port: number } | null {
  const env = process.env;
  const raw = secure ? env.https_proxy || env.HTTPS_PROXY || env.all_proxy || env.ALL_PROXY : env.http_proxy || env.HTTP_PROXY || env.all_proxy || env.ALL_PROXY;
  if (!raw) return null;
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host.startsWith('127.') || host === '::1') return null;
  for (const entry of (env.no_proxy || env.NO_PROXY || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)) {
    if (entry === '*') return null;
    if (entry.includes('/') ? ipv4InCidr(host, entry) : host === entry.replace(/^\./, '') || host.endsWith(entry.startsWith('.') ? entry : `.${entry}`)) return null;
  }
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:') return null;
    return { hostname: url.hostname, port: Number(url.port || 80) };
  } catch {
    return null;
  }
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
        const started = Date.now();
        const elapsed = () => `${Date.now() - started}ms`;
        console.info(`[browser-ws] connect ${target.origin}${target.path} session=${session}`);
        // Node ignores https_proxy; dial through it so a proxied network can still reach a remote server.
        const open = (tunnel?: Socket) => {
          const upstream = transport.request({
            hostname: target.hostname,
            port: target.port,
            method: 'GET',
            path,
            ...(tunnel ? { createConnection: () => (target.secure ? tls.connect({ socket: tunnel, servername: target.hostname }) : tunnel) } : {}),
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
            console.info(`[browser-ws] upgraded ${target.origin} in ${elapsed()}`);
            upSocket.on('close', () => console.info(`[browser-ws] closed ${target.origin} after ${elapsed()}`));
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
          upstream.on('error', (error) => {
            console.info(`[browser-ws] error ${target.origin} after ${elapsed()}: ${(error as NodeJS.ErrnoException).code || error.message}`);
            duplex.destroy();
          });
          upstream.on('response', (res) => {
            console.info(`[browser-ws] refused ${target.origin} with ${res.statusCode} in ${elapsed()}`);
            duplex.end(`HTTP/1.1 ${res.statusCode || 502} ${res.statusMessage || 'Bad Gateway'}\r\nConnection: close\r\n\r\n`);
            res.resume();
          });
          upstream.end();
        };
        const proxy = proxyFor(target.hostname, target.secure);
        if (!proxy) {
          open();
          return;
        }
        const connect = http.request({ hostname: proxy.hostname, port: proxy.port, method: 'CONNECT', path: `${target.hostname}:${target.port}`, headers: { Host: `${target.hostname}:${target.port}` } });
        connect.on('connect', (res, tunnel) => {
          if (res.statusCode !== 200) {
            console.info(`[browser-ws] proxy refused ${target.origin} with ${res.statusCode} in ${elapsed()}`);
            tunnel.destroy();
            duplex.destroy();
            return;
          }
          open(tunnel);
        });
        connect.on('error', (error) => {
          console.info(`[browser-ws] proxy error ${proxy.hostname}:${proxy.port} after ${elapsed()}: ${(error as NodeJS.ErrnoException).code || error.message}`);
          duplex.destroy();
        });
        connect.end();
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
        target: process.env.LH_DEV_API || 'http://127.0.0.1:9090',
        changeOrigin: true,
        ws: true,
      },
      '/lh-api': {
        target: process.env.LH_DEV_API || 'http://127.0.0.1:9090',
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
