import { createServer } from 'http';
import { parse as parseUrl } from 'url';
import { sanitizeLocation, sanitizeProfile, sanitizeQuestion } from './services/sanitize.js';
import { fetchAirQualityByCity } from './services/geocoding.js';
import { generatePlan, answerQuestionWithLlm } from './services/planner.js';
import { GEMINI } from './services/config.js';
import fs from 'fs';
import path from 'path';

const CSP =
  "default-src 'self'; " +
  "script-src 'self'; " +
  "style-src 'self'; " +
  "img-src 'self' data:; " +
  "connect-src 'self'; " +
  "frame-ancestors 'none'; " +
  "object-src 'none'; " +
  "base-uri 'self';";

const MIME_TYPES = Object.freeze({
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
});

function setSecurityHeaders(res) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

function respondJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function readBody(req, maxBytes = 102400) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString()));
    req.on('error', reject);
  });
}

function runAsyncRoute(response, handler) {
  Promise.resolve()
    .then(handler)
    .catch((error) => {
      if (!response.headersSent) {
        respondJson(response, 400, { error: error?.message || 'Request failed' });
      }
    });
}

function serveStaticAsset(pathname, response) {
  const staticRoot = path.resolve(process.cwd(), 'public', 'react-build');
  if (pathname === '/') {
    const indexPath = path.join(staticRoot, 'index.html');
    if (!fs.existsSync(indexPath)) return respondJson(response, 404, { error: 'Not found' });
    const content = fs.readFileSync(indexPath);
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(content);
    return;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return respondJson(response, 404, { error: 'Not found' });
  }

  if (decoded.includes('\0') || decoded.includes('\\') || /(^|\/)\.\.(\/|$)/.test(decoded)) {
    return respondJson(response, 404, { error: 'Not found' });
  }

  const relPath = decoded.replace(/^\/+/, '');
  const candidate = path.resolve(staticRoot, relPath);
  if (!candidate.startsWith(staticRoot + path.sep)) {
    return respondJson(response, 404, { error: 'Not found' });
  }

  try {
    const realRoot = fs.realpathSync(staticRoot);
    const realTarget = fs.realpathSync(candidate);
    if (!realTarget.startsWith(realRoot + path.sep) || !fs.statSync(realTarget).isFile()) {
      return respondJson(response, 404, { error: 'Not found' });
    }
    const content = fs.readFileSync(realTarget);
    const ext = path.extname(realTarget).toLowerCase();
    response.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    response.end(content);
  } catch {
    return respondJson(response, 404, { error: 'Not found' });
  }
}

function routeHandler(request, response) {
  const { pathname, query } = parseUrl(request.url, true);
  const method = request.method.toUpperCase();
  setSecurityHeaders(response);

  if (!['GET', 'POST', 'HEAD', 'OPTIONS'].includes(method)) {
    return respondJson(response, 405, { error: 'Method not allowed' });
  }

  if (pathname === '/health' || pathname === '/api/health') {
    return respondJson(response, 200, { status: 'ok' });
  }

  async function getRequestPayload() {
    if (method === 'POST') {
      if (request.body !== undefined && request.body !== null) {
        if (typeof request.body === 'string') {
          return request.body ? JSON.parse(request.body) : {};
        }
        return request.body;
      }
      const body = await readBody(request);
      return body ? JSON.parse(body) : {};
    }
    return query;
  }

  if ((pathname === '/api/plan' || pathname === '/plan') && ['GET', 'POST'].includes(method)) {
    runAsyncRoute(response, async () => {
      const payload = await getRequestPayload();
      let rawHousehold = payload.household || {};
      if (typeof rawHousehold === 'string') rawHousehold = JSON.parse(rawHousehold);
      const location = sanitizeLocation(payload.location || '');
      const profile = sanitizeProfile(rawHousehold);
      const airQuality = await fetchAirQualityByCity(location, { language: profile.language });
      const result = await generatePlan(location, profile, airQuality, GEMINI);
      return respondJson(response, 200, {
        ...result,
        fallback: result.source === 'fallback' || result.geminiDisabled,
        safetyThresholds: result.safetyThresholds,
      });
    });
    return;
  }

  if ((pathname === '/api/qa' || pathname === '/qa') && ['GET', 'POST'].includes(method)) {
    runAsyncRoute(response, async () => {
      const payload = await getRequestPayload();
      let rawHousehold = payload.household || {};
      if (typeof rawHousehold === 'string') rawHousehold = JSON.parse(rawHousehold);
      const location = sanitizeLocation(payload.location || '');
      const profile = sanitizeProfile(rawHousehold);
      const question = sanitizeQuestion(payload.question || '');
      const airQuality = await fetchAirQualityByCity(location, { language: profile.language });
      const answer = await answerQuestionWithLlm(question, airQuality, profile, GEMINI);
      return respondJson(response, 200, answer);
    });
    return;
  }

  if (pathname === '/' || pathname.startsWith('/assets/')) {
    return serveStaticAsset(pathname, response);
  }

  respondJson(response, 404, { error: 'Not found' });
}

const port = process.env.PORT || 8787;
const server = createServer(routeHandler);
const isTestEnv = process.env.NODE_ENV === 'test' ||
  process.env.npm_lifecycle_event === 'test' ||
  process.argv.some(arg => arg.includes('test'));

if (!isTestEnv && !process.env.VERCEL) {
  server.listen(port, () => console.log(`Server running on port ${port}`));
}

export { routeHandler, CSP, respondJson, server };
