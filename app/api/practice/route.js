import { createHash, randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { sameOrigin } from '../../../lib/access.mjs';
import { runtimeDb } from '../../../lib/db.mjs';
import { loadPractice, savePractice } from '../../../lib/practice-store.mjs';

export const dynamic = 'force-dynamic';

const maxBodyBytes = 8192;
const cookieLifetime = 60 * 60 * 24 * 365;
const ownerHash = token => createHash('sha256').update(token).digest('hex');

function cookieSettings(req) {
  const secure = Boolean(process.env.VERCEL) || new URL(req.url).protocol === 'https:';
  return {
    name: secure ? '__Host-lab-practice' : 'lab-practice',
    options: { secure, httpOnly: true, sameSite: 'lax', path: '/', maxAge: cookieLifetime }
  };
}

function tokenOf(req, name) {
  const value = req.cookies.get(name)?.value;
  return /^[a-f0-9]{64}$/.test(value ?? '') ? value : null;
}

function json(body, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

async function readBody(req) {
  const reader = req.body?.getReader();
  if (!reader) throw new Error('Body required');
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBodyBytes) {
        await reader.cancel();
        throw new Error('Body too large');
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    reader.releaseLock();
  }
}

export async function GET(req) {
  const db = runtimeDb();
  if (!db) return json({ error: 'Practice storage unavailable' }, 503);
  const { name, options } = cookieSettings(req);
  const existing = tokenOf(req, name);
  const token = existing ?? randomBytes(32).toString('hex');
  try {
    const { account } = await loadPractice(db, ownerHash(token));
    const response = json({ account });
    response.cookies.set(name, token, options);
    return response;
  } catch {
    return json({ error: 'Practice storage unavailable' }, 503);
  }
}

export async function POST(req) {
  if (!sameOrigin(req)) return json({ error: 'Forbidden' }, 403);
  const token = tokenOf(req, cookieSettings(req).name);
  if (!token) return json({ error: 'Open your practice account first' }, 401);
  const db = runtimeDb();
  if (!db) return json({ error: 'Practice storage unavailable' }, 503);
  let input;
  try {
    input = await readBody(req);
  } catch {
    return json({ error: 'Invalid practice request' }, 400);
  }
  if (!Number.isSafeInteger(input?.revision) || input.revision < 0) {
    return json({ error: 'Invalid practice revision' }, 400);
  }
  try {
    const { status, account } = await savePractice(db, ownerHash(token), input);
    return json({ account }, status);
  } catch {
    return json({ error: 'Practice storage unavailable' }, 503);
  }
}
