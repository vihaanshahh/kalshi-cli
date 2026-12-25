import { rm } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { apiClient } from './api.js';
import { parse } from './args.js';
import { credentials, keyPath, profilePath, readProfile, saveProfile } from './auth.js';
import { format, plain, previewText } from './output.js';
import { checkMarket, limitOrder, orderId, ticker } from './trade.js';

async function ask(message, liveWrite = false) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw new Error(liveWrite
      ? 'Live submissions require confirmation in an interactive terminal.'
      : 'For non-interactive login, supply --key-id and --key-file.');
  }
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  const controller = new AbortController();
  terminal.once('close', () => controller.abort());
  try {
    return (await terminal.question(message, { signal: controller.signal })).trim();
  } finally {
    terminal.close();
  }
}

function eventTicker(input) {
  if (!input.includes('/')) return ticker(input);
  const url = URL.canParse(input) ? new URL(input) : null;
  const origins = ['https://kalshi.com', 'https://www.kalshi.com', 'https://demo.kalshi.co'];
  const match = url?.pathname.match(/^\/markets\/[^/]+\/[^/]+\/([^/]+)\/?$/);
  if (!match || !origins.includes(url.origin)) throw new Error('Expected a Kalshi event URL or event ticker.');
  // Only extract the event. Ignore trade parameters and never fetch the supplied URL.
  return ticker(match[1]);
}

function searchSeries(series, query, limit) {
  const words = query.toLowerCase().trim().split(/\s+/);
  if (!words[0]) throw new Error('Enter a keyword to search for.');
  const matches = series.filter(s => {
    const fields = [s.ticker, s.title, s.category, ...(s.tags ?? [])].join(' ').toLowerCase();
    return words.every(word => fields.includes(word));
  });
  matches.sort((a, b) => Number(b.volume_fp ?? 0) - Number(a.volume_fp ?? 0));
  return { series: matches.slice(0, limit), total: matches.length };
}

async function readCommand(client, command, arg, options) {
  const { limit, cursor, series, event, status, depth } = options;
  const page = { limit, cursor };
  if (options.ticker != null) page.ticker = ticker(options.ticker);
  switch (command) {
    case 'search': {
      const data = await client.get('/series', { include_volume: true });
      return searchSeries(data.series, arg, limit);
    }
    case 'markets': {
      const data = await client.get('/markets', {
        ...page, status: 'open', mve_filter: 'exclude',
        series_ticker: series != null ? ticker(series) : undefined,
        event_ticker: event != null ? eventTicker(event) : undefined,
      });
      // The open filter uses stored status and can include markets past close.
      return { ...data, markets: data.markets.filter(m => m.status === 'active') };
    }
    case 'market': return client.get(`/markets/${ticker(arg)}`);
    case 'book': return client.get(`/markets/${ticker(arg)}/orderbook`, { depth });
    case 'balance': return client.get('/portfolio/balance');
    case 'positions': return client.get('/portfolio/positions', { ...page, count_filter: 'position' });
    case 'orders': return client.get('/portfolio/orders', { ...page, status });
    case 'order': return client.get(`/portfolio/orders/${orderId(arg)}`);
    case 'fills': return client.get('/portfolio/fills', page);
    default: throw new Error('Unknown command.');
  }
}

async function trade(client, command, args, options, prompt) {
  const cancel = command === 'cancel';
  let preview;
  if (cancel) {
    const id = orderId(args[0]);
    const { order } = await client.get(`/portfolio/orders/${id}`);
    if (order?.order_id !== id || !order.ticker) throw new Error('Unexpected order returned by Kalshi.');
    if (order.status !== 'resting') throw new Error(`Order is ${order.status}. Only resting orders can be canceled.`);
    preview = { preview: true, action: 'cancel', order };
  } else {
    const plan = limitOrder(command, args[0], args[1].toLowerCase(), options);
    const { market } = await client.get(`/markets/${plan.order.ticker}`);
    checkMarket(market, plan.order);
    preview = { preview: true, ...plan, title: market.title, yes_sub_title: market.yes_sub_title };
  }

  if (!options.submit) return preview;
  if (options.live) {
    const answer = await prompt(`\nLIVE — real funds\n${plain(previewText(preview))}\nType LIVE to submit: `, true);
    if (answer !== 'LIVE') throw new Error('Aborted. No request submitted.');
  }
  const { order } = preview;
  try {
    const result = cancel ? await client.cancel(order) : await client.place(order);
    if (!result.order_id || (cancel && result.order_id !== order.order_id)) {
      throw new Error('Missing or unexpected order ID in the response.');
    }
    return result;
  } catch (err) {
    const id = cancel ? `Order ID ${order.order_id}` : `Client order ID ${order.client_order_id}`;
    throw new Error(`${err.message} ${id}. Check kalshi orders${options.live ? ' --live' : ''} --json before retrying.`);
  }
}

export async function run(argv, { fetchImpl, prompt = ask, configHome } = {}) {
  const { help, command, args, options } = parse(argv);
  if (help) return help;

  const environment = options.live ? 'live' : 'demo';
  const path = profilePath(options.live, configHome);
  let data;
  if (command === 'login') {
    const site = options.live ? 'kalshi.com' : 'demo.kalshi.co';
    const keyId = options['key-id'] ?? await prompt(
      `Create a key at https://${site} under Account & security → API Keys.\n${environment} API key ID: `);
    const keyFile = keyPath(options['key-file'] ?? await prompt('Private key file path: '));
    if ([profilePath(false, configHome), profilePath(true, configHome)].includes(keyFile)) {
      throw new Error('Keep the private key separate from the CLI profiles.');
    }
    const client = apiClient(environment, await credentials({ keyId, keyFile }), fetchImpl);
    const balance = await client.get('/portfolio/balance');
    if (balance.balance == null && balance.balance_dollars == null) throw new Error('Could not verify balance access.');
    await saveProfile(path, { keyId, keyFile });
    data = { logged_in: true };
  } else if (command === 'logout') {
    await rm(path, { force: true });
    data = { logged_in: false };
  } else {
    const privateRead = ['balance', 'positions', 'orders', 'order', 'fills', 'cancel'].includes(command);
    const auth = privateRead || options.submit ? await credentials(await readProfile(path, options.live)) : null;
    const client = apiClient(environment, auth, fetchImpl);
    data = ['buy', 'sell', 'cancel'].includes(command)
      ? await trade(client, command, args, options, prompt)
      : await readCommand(client, command, args[0], options);
  }
  if (options.json) return JSON.stringify({ ...data, environment }, null, 2);
  return `[${environment.toUpperCase()}] ${format(command, data, options.live)}`;
}
