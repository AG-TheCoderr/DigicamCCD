import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOTS_DIR = path.join(ROOT, 'screenshots');
fs.mkdirSync(SHOTS_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const full = path.join(ROOT, rel);
      if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(full);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

/** Minimal zero-dependency RFC 6455 WebSocket client for Chrome DevTools Protocol. */
class MiniCdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.seq = 0;
    this.pending = new Map();
    this.buf = Buffer.alloc(0);
    this.socket = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const u = new URL(this.wsUrl);
      const key = crypto.randomBytes(16).toString('base64');
      const socket = net.createConnection({ host: u.hostname, port: Number(u.port) });
      this.socket = socket;
      let upgraded = false;

      socket.on('connect', () => {
        socket.write(
          `GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
            `Host: ${u.host}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`,
        );
      });

      socket.on('data', (chunk) => {
        this.buf = Buffer.concat([this.buf, chunk]);
        if (!upgraded) {
          const idx = this.buf.indexOf('\r\n\r\n');
          if (idx === -1) return;
          this.buf = this.buf.subarray(idx + 4);
          upgraded = true;
          resolve();
        }
        this.parseFrames();
      });

      socket.on('error', reject);
    });
  }

  parseFrames() {
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const opcode = b0 & 0x0f;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }
      if (this.buf.length < offset + len) return;
      const payload = this.buf.subarray(offset, offset + len);
      this.buf = this.buf.subarray(offset + len);

      if (opcode === 1) {
        const msg = JSON.parse(payload.toString('utf8'));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message));
          else resolve(msg.result);
        }
      }
    }
  }

  send(method, params = {}) {
    const id = ++this.seq;
    const data = Buffer.from(JSON.stringify({ id, method, params }), 'utf8');
    const mask = crypto.randomBytes(4);
    let header;
    if (data.length < 126) {
      header = Buffer.from([0x81, 0x80 | data.length]);
    } else if (data.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(data.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(data.length), 2);
    }
    const masked = Buffer.alloc(data.length);
    for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i & 3];
    this.socket.write(Buffer.concat([header, mask, masked]));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }

  async eval(expr) {
    const res = await this.send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  close() {
    this.socket?.end();
  }
}

async function launchChrome(port, userDataDir, extraArgs = []) {
  const bin = process.env.CHROME_BIN || (fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : '/usr/bin/chromium');
  const proc = spawn(
    bin,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      ...extraArgs,
      'about:blank',
    ],
    { stdio: ['ignore','ignore','pipe'] },
  );
  let stderr = '';
  proc.stderr.on('data', b => { stderr = (stderr + b.toString()).slice(-3000); });
  let spawnError;
  proc.on('error', e => { spawnError=e; });

  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 150));
    try {
      if (spawnError || proc.exitCode !== null) break;
      const actualPort = Number(fs.readFileSync(path.join(userDataDir,'DevToolsActivePort'),'utf8').split('\n')[0]);
      const res = await fetch(`http://127.0.0.1:${actualPort}/json/list`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return { proc, wsUrl: page.webSocketDebuggerUrl };
    } catch {
      // retry
    }
  }
  proc.kill('SIGKILL');
  throw new Error('Failed to connect to headless Chromium: '+(spawnError?.message||stderr||String(proc.exitCode)));
}

async function waitFor(cdp, expr, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await cdp.eval(expr);
    if (v) return v;
    await new Promise((r) => setTimeout(r, 120));
  }
  const dbg = await cdp.eval(`({ app: Boolean(window.__DIGICAM_APP__), snap: window.__DIGICAM_APP__?.controller.getSnapshot().session, html: document.body.innerText.slice(0,200) })`).catch(e => String(e)); throw new Error(`Timeout waiting for: ${expr}\nDEBUG: ${JSON.stringify(dbg)}`);
}

async function snapPng(cdp, width, height, filename, isMobile = false) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: isMobile ? 2 : 1,
    mobile: isMobile,
  });
  await new Promise((r) => setTimeout(r, 250));
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const outPath = path.join(SHOTS_DIR, filename);
  fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
  const overflow = await cdp.eval(`({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
    scrollH: document.documentElement.scrollHeight,
    clientH: document.documentElement.clientHeight,
  })`);
  return { outPath, overflow };
}

async function main() {
  const { server, port } = await startStaticServer();
  const baseUrl = `http://127.0.0.1:${port}/`;
  const results = {};

  // ---- Pass 1: Real browser with fake camera stream, IndexedDB persistence, SW offline reload, & 4 screenshots ----
  const userDir1 = `/tmp/digicam-chrome-${Date.now()}-1`;
  const { proc: proc1, wsUrl: ws1 } = await launchChrome(9231, userDir1, [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
  ]);
  const cdp = new MiniCdp(ws1);
  try {
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    await cdp.send('Page.navigate', { url: baseUrl });
    await waitFor(cdp, `window.__DIGICAM_APP__?.controller.getSnapshot().session.operationalReady === true`, 15000);
    // Let a few live frames render to the LCD canvas
    await new Promise((r) => setTimeout(r, 500));

    // Actual rendered validation: hidden overlays must not cover the viewfinder.
    // Read real canvas pixels from Chromium's synthetic camera stream, never an injected UI mock.
    await waitFor(cdp, `(() => {
      const c = document.querySelector('.dc-canvas');
      const ctx = c?.getContext('2d');
      if (!ctx || !c.width || !c.height) return false;
      const data = ctx.getImageData(0,0,c.width,c.height).data;
      for(let i=0;i<data.length;i+=4) if(data[i+3] && (data[i] || data[i+1] || data[i+2])) return true;
      return false;
    })()`, 12000);
    const verifyPreviewLayout = async () => {
      const result = await cdp.eval(`(() => {
        const lcd = document.querySelector('.dc-lcd');
        const r = lcd.getBoundingClientRect();
        const center = document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
        const overlays = [...document.querySelectorAll('.dc-lcd [hidden]')].map(e=>({name:e.className,display:getComputedStyle(e).display}));
        const controls = [...document.querySelectorAll('[data-action="shutter"], [data-action="menu"], [data-action="play"], [data-dpad="confirm"]')].filter(e=>getComputedStyle(e).display!=='none' && e.getClientRects().length).map(e=>({name:e.getAttribute('data-action')||e.getAttribute('data-dpad'),rect:e.getBoundingClientRect().toJSON()}));
        return {center:center?.className,overlays,controls,width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth};
      })()`);
      assert.equal(result.center, 'dc-canvas', 'LCD center is covered instead of showing the preview');
      assert.ok(result.overlays.every(x=>x.display==='none'), JSON.stringify(result.overlays));
      assert.ok(result.controls.some(x=>x.name==='shutter'),'No visible shutter');
      assert.ok(result.controls.every(x=>x.rect.x>=0 && x.rect.right<=result.width+1 && x.rect.y>=0 && x.rect.bottom<=result.height+1), JSON.stringify(result.controls));
      assert.ok(result.scrollWidth<=result.width+1,'Horizontal overflow');
      return result;
    };
    // Screenshot 1: Desktop 1366x768 live viewfinder
    results.desktopLive = await snapPng(cdp, 1366, 768, 'desktop-1366x768.png', false);
    results.desktopPreview = await verifyPreviewLayout();

    // Screenshot 2: Landscape Phone 844x390
    results.landscapePhone = await snapPng(cdp, 844, 390, 'landscape-844x390.png', true);
    results.landscapePreview = await verifyPreviewLayout();

    // Screenshot 3: Portrait Phone 390x844
    results.portraitPhone = await snapPng(cdp, 390, 844, 'portrait-390x844.png', true);
    results.portraitPreview = await verifyPreviewLayout();

    // Reset to desktop for interactive tests & Menu screenshot
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await new Promise((r) => setTimeout(r, 200));

    // Open Menu and take Screenshot 4
    await cdp.eval(`document.querySelector('[data-action="menu"]').click()`);
    await waitFor(cdp, `window.__DIGICAM_APP__.controller.getSnapshot().menu.open === true`);
    results.desktopMenu = await snapPng(cdp, 1366, 768, 'desktop-menu-1366x768.png', false);
    await cdp.eval(`document.querySelector('[data-action="back"]').click()`);
    await waitFor(cdp, `window.__DIGICAM_APP__.controller.getSnapshot().menu.open === false`);

    await verifyPreviewLayout();
    if (process.argv.includes('--preview-only')) {
      console.log(JSON.stringify(results,null,2));
      server.close();
      return;
    }

    // Capture a real photo through Skin 01 shutter button (simulated pointerdown/pointerup)
    await cdp.eval(`(async () => {
      const btn = document.querySelector('.dc-top-controls [data-action="shutter"]');
      btn.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, bubbles: true }));
      btn.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, bubbles: true }));
    })()`);
    await waitFor(cdp, `window.__DIGICAM_APP__.controller.getSnapshot().gallery.totalCount >= 1`, 10000);
    const afterShot = await cdp.eval(`({
      total: window.__DIGICAM_APP__.controller.getSnapshot().gallery.totalCount,
      durability: window.__DIGICAM_APP__.controller.getSnapshot().gallery.storageDurability,
    })`);
    results.liveCapture = afterShot;

    // Test pointercancel does NOT capture a second photo
    await cdp.eval(`(() => {
      const btn = document.querySelector('.dc-top-controls [data-action="shutter"]');
      btn.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, bubbles: true }));
      btn.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 2, bubbles: true }));
      btn.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, bubbles: true }));
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    results.afterPointerCancelCount = await cdp.eval(`window.__DIGICAM_APP__.controller.getSnapshot().gallery.totalCount`);

    // Test Service Worker active & reload offline!
    const swReady = await waitFor(
      cdp,
      `navigator.serviceWorker.getRegistration('./').then(r => Boolean(r && (r.active || r.installing || r.waiting)))`,
      8000,
    );
    await new Promise((r) => setTimeout(r, 600));

    // Reload online first to ensure SW controls page, then reload OFFLINE
    await cdp.send('Page.reload', { ignoreCache: false });
    await waitFor(cdp, `window.__DIGICAM_APP__?.controller.getSnapshot().session.initialized === true`, 12000);
    const persistedAfterReload = await cdp.eval(`window.__DIGICAM_APP__.controller.getSnapshot().gallery.totalCount`);

    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await cdp.send('Page.reload', { ignoreCache: false });
    await waitFor(cdp, `window.__DIGICAM_APP__?.controller.getSnapshot().session.initialized === true`, 12000);
    const offlineState = await cdp.eval(`({
      initialized: window.__DIGICAM_APP__.controller.getSnapshot().session.initialized,
      galleryCount: window.__DIGICAM_APP__.controller.getSnapshot().gallery.totalCount,
      hasCameraDom: Boolean(document.querySelector('.dc-camera')),
    })`);
    results.pwaOffline = { swReady, persistedAfterReload, offlineState };
  } finally {
    cdp.close();
    proc1.kill('SIGKILL');
    try { fs.rmSync(userDir1, { recursive: true, force: true }); } catch {}
  }

  // ---- Pass 2: Permission Denial Handling ----
  const userDir2 = `/tmp/digicam-chrome-${Date.now()}-2`;
  const { proc: proc2, wsUrl: ws2 } = await launchChrome(9232, userDir2, [
    '--deny-permission-prompts',
  ]);
  const cdp2 = new MiniCdp(ws2);
  try {
    await cdp2.connect();
    await cdp2.send('Page.enable');
    await cdp2.send('Runtime.enable');
    await cdp2.send('Page.navigate', { url: baseUrl });
    await waitFor(cdp2, `Boolean(window.__DIGICAM_APP__?.controller.getSnapshot().session.lastError)`, 12000);
    results.permissionDenied = await cdp2.eval(`({
      errorCode: window.__DIGICAM_APP__.controller.getSnapshot().session.lastError?.code,
      screenTitle: document.querySelector('.dc-state-title')?.textContent?.trim(),
      hasRetryBtn: Boolean(document.querySelector('[data-state-action="retry"]')),
    })`);
  } finally {
    cdp2.close();
    proc2.kill('SIGKILL');
    try { fs.rmSync(userDir2, { recursive: true, force: true }); } catch {}
  }

  server.close();
  console.log(JSON.stringify(results, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
