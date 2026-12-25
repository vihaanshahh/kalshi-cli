import { constants, sign } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const hosts = {
  demo: { read: 'external-api-read.demo.kalshi.co', trade: 'external-api.demo.kalshi.co' },
  live: { read: 'external-api-read.kalshi.com', trade: 'external-api.kalshi.com' },
};

function authHeaders({ keyId, key }, method, path) {
  const timestamp = String(Date.now());
  const message = Buffer.from(timestamp + method + path);
  const signature = key.asymmetricKeyType === 'ed25519'
    ? sign(null, message, key)
    : sign('sha256', message, {
        key,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
      });
  return {
    'KALSHI-ACCESS-KEY': keyId,
    'KALSHI-ACCESS-TIMESTAMP': timestamp,
    'KALSHI-ACCESS-SIGNATURE': signature.toString('base64'),
  };
}

export function apiClient(environment, auth, fetchImpl = fetch) {
  const { read, trade } = hosts[environment];

  async function request(method, path, query = {}, body, attempt = 0) {
    const host = method === 'GET' ? read : trade;
    const url = new URL(`https://${host}/trade-api/v2${path}`);
    for (const [name, value] of Object.entries(query)) {
      if (value != null) url.searchParams.set(name, value);
    }
    const headers = { Accept: 'application/json' };
    if (path.startsWith('/portfolio/')) {
      if (!auth) throw new Error('This request requires login.');
      Object.assign(headers, authHeaders(auth, method, url.pathname));
    }
    if (body) headers['Content-Type'] = 'application/json';

    // Never forward signed headers to a redirect or replay an uncertain write.
    let response, text;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      });
      text = await response.text();
    } catch (err) {
      throw new Error(`${method} ${path} failed (${err.cause?.code ?? err.message}).`);
    }

    // Login checks the balance, which can be limited to one read per second.
    // Rebuild the signature on each retry and leave long cooldowns to the caller.
    if (method === 'GET' && response.status === 429 && attempt < 2) {
      const retryAfter = response.headers.get('retry-after');
      const delay = !retryAfter ? 1000 * 2 ** attempt
        : /^\d+(\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000
        : Date.parse(retryAfter) - Date.now();
      if (delay <= 5000) {
        await sleep(Math.max(100, delay));
        return request(method, path, query, body, attempt + 1);
      }
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch {
      if (response.ok) throw new Error('Invalid JSON response from Kalshi.');
    }
    if (!response.ok) {
      const error = data?.error ?? data;
      const detail = [error?.code, error?.message, error?.details].filter(v => typeof v === 'string').join(' — ');
      const hint = response.status === 401 ? ' Check the key pair, environment and system clock.' : '';
      throw new Error(`Kalshi ${response.status} ${detail || response.statusText}.${hint}`);
    }
    if (!data || typeof data !== 'object') throw new Error('Empty response from Kalshi.');
    return data;
  }

  return {
    get: (path, query) => request('GET', path, query),
    place: order => request('POST', '/portfolio/events/orders', {}, order),
    cancel: order => request('DELETE', `/portfolio/events/orders/${order.order_id}`, {
      market_ticker: order.ticker,
      subaccount: order.subaccount_number,
    }),
  };
}
