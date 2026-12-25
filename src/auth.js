import { createPrivateKey, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export function profilePath(live, base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')) {
  return join(base, 'kalshi-cli', live ? 'live.json' : 'demo.json');
}

export async function readProfile(path, live) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
    throw new Error(`No usable ${live ? 'live' : 'demo'} profile. Run kalshi login${live ? ' --live' : ''}.`);
  }
}

export async function saveProfile(path, { keyId, keyFile }) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}`;
  try {
    await writeFile(temp, JSON.stringify({ keyId, keyFile }) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

export function keyPath(input) {
  if (!input) throw new Error('Provide the path to your downloaded private key.');
  return input.startsWith('~/') ? join(homedir(), input.slice(2)) : resolve(input);
}

export async function credentials({ keyId, keyFile }) {
  if (typeof keyId !== 'string' || !/^[\w-]{1,128}$/.test(keyId)) {
    throw new Error('Enter a Kalshi API key ID. Keep the private key in its file.');
  }
  const file = await open(keyFile, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 65536) throw new Error('Expected a private key file in PEM format.');
    if (process.platform !== 'win32' && (stat.mode & 0o077)) {
      throw new Error('Your key is accessible to others. Run chmod 600 on the private key file.');
    }

    const pem = await file.readFile();
    let key;
    try {
      key = createPrivateKey(pem);
    } catch {
      throw new Error('Cannot read the private key. Use an unencrypted Kalshi PEM file.');
    } finally {
      pem.fill(0);
    }
    if (!['ed25519', 'rsa'].includes(key.asymmetricKeyType)) {
      throw new Error('Kalshi requires an Ed25519 or RSA private key.');
    }
    return { keyId, key };
  } finally {
    await file.close();
  }
}
