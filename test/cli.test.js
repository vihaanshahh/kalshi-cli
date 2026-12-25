import assert from 'node:assert/strict';
import { constants, generateKeyPairSync, verify } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { profilePath } from '../src/auth.js';
import { run } from '../src/cli.js';

const market = {
  ticker: 'TEST', title: 'Example market', status: 'active', market_type: 'binary',
  notional_value_dollars: '1.0000', price_ranges: [{ start: '0', end: '1', step: '0.01' }],
};
const resting = {
  order_id: 'abc-123', ticker: 'TEST', status: 'resting', book_side: 'ask',
  yes_price_dollars: '0.6500', remaining_count_fp: '3.00', fill_count_fp: '0.00', subaccount_number: 2,
};
const buy = 'buy test NO --count 3 --price .35';
const balance = { balance: 23, portfolio_value: 456, balance_dollars: '0.2350' };

async function fixture(t, type = 'ed25519') {
  const dir = await mkdtemp(join(tmpdir(), 'kalshi-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'key.pem');
  const profile = profilePath(false, dir);
  const { privateKey, publicKey } = generateKeyPairSync(type, type === 'rsa' ? { modulusLength: 2048 } : {});
  await writeFile(file, privateKey.export({ type: type === 'rsa' ? 'pkcs1' : 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const calls = [];
  const replies = [];
  const fetchImpl = async (url, request) => {
    calls.push({ url, ...request });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    if (reply === undefined) throw new Error('Unexpected HTTP request');
    return reply instanceof Response ? reply : Response.json(reply);
  };
  const cli = (line, extra) => run(line.split(' '), { configHome: dir, fetchImpl, ...extra });
  const login = async (live = false) => {
    replies.push(balance);
    return cli(`login --key-id demo-id --key-file ${file}${live ? ' --live' : ''}`);
  };
  return { cli, login, profile, file, calls, replies, publicKey };
}

function verifySignature(call, publicKey, expected) {
  const headers = call.headers;
  assert.equal(headers['KALSHI-ACCESS-KEY'], 'demo-id');
  const time = headers['KALSHI-ACCESS-TIMESTAMP'];
  assert.match(time, /^\d{13}$/);
  const signature = Buffer.from(headers['KALSHI-ACCESS-SIGNATURE'], 'base64');
  const message = Buffer.from(time + expected);
  const rsa = publicKey.asymmetricKeyType === 'rsa';
  const key = rsa ? { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 } : publicKey;
  assert.ok(verify(rsa ? 'sha256' : null, message, key, signature));
  assert.equal(call.redirect, 'error');
}

for (const type of ['ed25519', 'rsa']) {
  test(`${type} login, signed pagination, profile permissions and logout`, async t => {
    const { cli, login, file, profile, calls, replies, publicKey } = await fixture(t, type);
    assert.match(await login(), /DEMO.*verified/);
    assert.deepEqual(JSON.parse(await readFile(profile)), { keyId: 'demo-id', keyFile: file });
    if (process.platform !== 'win32') assert.equal((await stat(profile)).mode & 0o777, 0o600);
    assert.equal(calls[0].url.host, 'external-api-read.demo.kalshi.co');
    verifySignature(calls[0], publicKey, 'GET/trade-api/v2/portfolio/balance');

    replies.push({ orders: [resting], cursor: 'next' }, balance);
    assert.match(await cli('orders --ticker test --status resting --limit 2 --cursor a+b='), /abc-123.*\nNext page/);
    assert.deepEqual(Object.fromEntries(calls[1].url.searchParams), { ticker: 'TEST', status: 'resting', limit: '2', cursor: 'a+b=' });
    verifySignature(calls[1], publicKey, 'GET/trade-api/v2/portfolio/orders');
    assert.match(await cli('balance'), /\$0\.235[\s\S]*\$4\.56/);
    assert.match(await cli('logout'), /removed/);
    await assert.rejects(cli('balance'), /kalshi login/);
    await stat(file);
    assert.equal(calls.length, 3);
  });
}

test('failed login leaves prior profile untouched and never prints private keys', async t => {
  const { cli, login, profile, file, replies, calls } = await fixture(t);
  await login();
  const before = await readFile(profile, 'utf8');
  replies.push(Response.json({ error: { code: 'invalid_signature' } }, { status: 401 }));
  await assert.rejects(cli(`login --key-id wrong --key-file ${file}`), /401 invalid_signature/);
  assert.equal(await readFile(profile, 'utf8'), before);
  if (process.platform !== 'win32') {
    await chmod(file, 0o644);
    await assert.rejects(cli('balance'), /chmod 600/);
    await chmod(file, 0o600);
  }
  await writeFile(file, 'invalid secret value');
  await assert.rejects(cli('balance'), /Cannot read the private key/);
  assert.equal(calls.length, 2);
});

test('rate-limited reads retry with a fresh signature but writes are never replayed', async t => {
  const { cli, login, calls, replies, publicKey } = await fixture(t);
  const limited = () => Response.json({ error: { code: 'too_many_requests' } }, { status: 429 });
  await login();
  replies.push(limited(), balance, { market }, limited());
  assert.match(await cli('balance'), /Available cash/);
  verifySignature(calls[2], publicKey, 'GET/trade-api/v2/portfolio/balance');
  assert.notEqual(calls[1].headers['KALSHI-ACCESS-SIGNATURE'], calls[2].headers['KALSHI-ACCESS-SIGNATURE']);
  await assert.rejects(cli(`${buy} --submit`), /429 too_many_requests/);
  assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'GET', 'GET', 'POST']);
});

test('read retries are bounded and respect long Retry-After values', async t => {
  const { cli, calls, replies } = await fixture(t);
  for (const delay of ['0', '0', '0', '60']) {
    replies.push(new Response('', { status: 429, headers: { 'Retry-After': delay } }));
  }
  await assert.rejects(cli('markets'), /429/);
  assert.equal(calls.length, 3);
  await assert.rejects(cli('markets'), /429/);
  assert.equal(calls.length, 4);
});

test('public preview requires no login and sends no credentials or mutation', async t => {
  const { cli, replies, calls } = await fixture(t);
  replies.push({ market }, { market }, { market: { ...market, status: 'inactive' } });
  const preview = JSON.parse(await cli(`${buy} --json`));
  assert.equal(preview.environment, 'demo');
  assert.equal(preview.preview, true);
  assert.equal(preview.order.price, '0.6500');
  assert.match(await cli('sell TEST yes --price .50 --count 2 --live'), /LIVE.*Preview only[\s\S]+reduce only/);
  await assert.rejects(cli(buy), /inactive/);
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.method, 'GET');
    assert.equal(call.url.pathname, '/trade-api/v2/markets/TEST');
    assert.equal(call.headers['KALSHI-ACCESS-KEY'], undefined);
  }
});

test('submit a demo order through the trading host, with no replay on a lost response', async t => {
  const { cli, replies, calls, login, publicKey } = await fixture(t);
  await login();
  replies.push({ market }, { order_id: 'placed', fill_count: '1.00', remaining_count: '2.00' });
  assert.match(await cli(`${buy} --submit`), /placed.*filled 1.00/);
  const post = calls[2];
  assert.equal(post.url.href, 'https://external-api.demo.kalshi.co/trade-api/v2/portfolio/events/orders');
  assert.equal(post.method, 'POST');
  assert.equal(calls[1].headers['KALSHI-ACCESS-KEY'], undefined);
  verifySignature(post, publicKey, 'POST/trade-api/v2/portfolio/events/orders');
  const order = JSON.parse(post.body);
  assert.equal(order.side, 'ask');
  assert.equal(order.price, '0.6500');
  assert.equal(order.count, '3.00');
  replies.push({ market }, new Error('timed out'));
  await assert.rejects(cli(`${buy} --submit`), /timed out.*Client order ID.*before retrying/);
  assert.equal(calls.length, 5);
  assert.notEqual(JSON.parse(calls[4].body).client_order_id, order.client_order_id);
});

test('live order needs exact confirmation and uses separate production hosts', async t => {
  const { cli, login, replies, calls } = await fixture(t);
  assert.notEqual(profilePath(true), profilePath(false));
  await login(true);
  replies.push({ market }, { market }, { order_id: 'placed', fill_count: '0.00', remaining_count: '3.00' });
  const command = `--live ${buy} --submit`;
  await assert.rejects(cli(command, { prompt: async () => 'no' }), /Aborted/);
  assert.equal(calls.length, 2);
  await cli(command, { prompt: async question => {
    assert.match(question, /real funds[\s\S]*BUY 3.00 NO at \$0.35.*TEST/);
    return 'LIVE';
  } });
  assert.deepEqual(calls.map(c => c.url.host), [
    'external-api-read.kalshi.com', 'external-api-read.kalshi.com',
    'external-api-read.kalshi.com', 'external-api.kalshi.com',
  ]);
});

test('login and logout affect only the selected environment', async t => {
  const { cli, login, replies, calls } = await fixture(t);
  await login();
  await assert.rejects(cli('balance --live'), /kalshi login --live/);
  await login(true);
  await cli('logout');
  await assert.rejects(cli('balance'), /kalshi login/);
  replies.push(balance);
  assert.match(await cli('balance --live'), /LIVE/);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].url.host, 'external-api-read.kalshi.com');
});

test('cancel previews and checks status before sending a single signed, routed DELETE', async t => {
  const { cli, login, replies, calls, publicKey } = await fixture(t);
  await login();
  replies.push({ order: resting }, { order: { ...resting, status: 'executed' } },
    { order: resting }, { order_id: resting.order_id, reduced_by: '3.00' });
  assert.match(await cli('cancel abc-123'), /Preview only/);
  await assert.rejects(cli('cancel abc-123 --submit'), /Only resting/);
  assert.match(await cli('cancel abc-123 --submit'), /Canceled abc-123/);
  assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'GET', 'GET', 'DELETE']);
  assert.equal(calls[3].url.pathname, '/trade-api/v2/portfolio/orders/abc-123');
  const call = calls[4];
  assert.equal(call.url.pathname, '/trade-api/v2/portfolio/events/orders/abc-123');
  assert.deepEqual(Object.fromEntries(call.url.searchParams), { market_ticker: 'TEST', subaccount: '2' });
  verifySignature(call, publicKey, 'DELETE/trade-api/v2/portfolio/events/orders/abc-123');
});

test('login prompts ask for the ID and path, never the key contents', async t => {
  const { cli, replies, file } = await fixture(t);
  const prompts = [];
  const answers = ['key-id', file];
  replies.push(balance);
  const result = await cli('login --json', { prompt: async question => {
    prompts.push(question);
    return answers.shift();
  } });
  assert.match(prompts[0], /demo.kalshi.co.*\n.*ID/);
  assert.match(prompts[1], /file path/);
  assert.deepEqual(JSON.parse(result), { environment: 'demo', logged_in: true });
});

test('event links are local filters only and stale closed markets are omitted', async t => {
  const { cli, replies, calls } = await fixture(t);
  replies.push({ markets: [market, { ...market, ticker: 'STALE', status: 'closed' }], cursor: 'more' });
  const text = await cli('markets --event https://kalshi.com/markets/kxtest/test/kxtest-28?op_side=buy');
  assert.match(text, /TEST.*Example market/);
  assert.doesNotMatch(text, /STALE/);
  assert.match(text, /--cursor more/);
  const { url } = calls[0];
  assert.equal(url.host, 'external-api-read.demo.kalshi.co');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    event_ticker: 'KXTEST-28', limit: '20', mve_filter: 'exclude', status: 'open',
  });
  await assert.rejects(cli('markets --event https://example.org/markets/abc/def/ghi'), /event URL/);
  assert.equal(calls.length, 1);
});

test('keyword search ranks matches by volume and book displays best bids first', async t => {
  const { cli, replies, calls } = await fixture(t);
  replies.push({ series: [
    { ticker: 'ABC', title: 'Test series', volume_fp: '4.00' },
    { ticker: 'IGNORED', title: 'Other', volume_fp: '100.00' },
    { ticker: 'TOP', title: 'Test series 2', volume_fp: '25.00' },
  ] }, { orderbook_fp: { no_dollars: [], yes_dollars: [['0.4000', '2.00'], ['0.5300', '2.00']] } });
  const result = JSON.parse(await cli('search TEST --limit 1 --json'));
  assert.equal(result.total, 2);
  assert.equal(result.series[0].ticker, 'TOP');
  assert.match(await cli('book TEST --depth 2'), /\$0\.53[\s\S]*\$0\.40/);
  assert.equal(calls[1].url.search, '?depth=2');
});

test('portfolio list and detail commands send authenticated, filtered requests', async t => {
  const { cli, replies, calls, login, publicKey } = await fixture(t);
  await login();
  replies.push({ market_positions: [{ ticker: 'TEST', position_fp: '-1.50' }] },
    { fills: [{ ticker: 'TEST', count_fp: '3.50' }] }, { order: resting });
  assert.match(await cli('positions --ticker test'), /TEST\s+-1.50/);
  assert.match(await cli('fills --ticker test'), /TEST.*3.50/);
  assert.match(await cli('order abc-123'), /abc-123.*resting/);
  assert.equal(calls[1].url.searchParams.get('count_filter'), 'position');
  assert.equal(calls[2].url.searchParams.get('ticker'), 'TEST');
  verifySignature(calls[1], publicKey, 'GET/trade-api/v2/portfolio/positions');
  verifySignature(calls[2], publicKey, 'GET/trade-api/v2/portfolio/fills');
  verifySignature(calls[3], publicKey, 'GET/trade-api/v2/portfolio/orders/abc-123');
});
