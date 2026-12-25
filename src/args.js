import { parseArgs } from 'node:util';

const flags = {
  live: [null, 'Use production for this command only (default demo)'],
  json: [null, 'Write JSON to stdout'],
  help: [null, 'Show help'],
  'key-id': ['ID', 'Kalshi API key ID'],
  'key-file': ['PATH', 'Path to your Ed25519 or RSA private key file'],
  limit: ['N', 'Page size from 1 to 1000 (default 20)'],
  cursor: ['TOKEN', 'Continue from the previous page'],
  series: ['SERIES', 'Filter by series ticker'],
  event: ['EVENT', 'Filter by event ticker or Kalshi event URL'],
  ticker: ['MARKET', 'Filter by market ticker'],
  status: ['STATE', 'Filter orders by resting, executed or canceled'],
  depth: ['N', 'Bid levels per side from 1 to 100 (default 5)'],
  count: ['N', 'Contracts, e.g. 1 or 2.50'],
  price: ['USD', 'Limit in dollars for the selected outcome, e.g. 0.45'],
  tif: ['TIF', 'gtc (default), ioc or fok'],
  submit: [null, 'Send the order or cancellation. Live also requires typing LIVE.'],
};

const commands = {
  login:     ['', 'Verify and save a key ID and key file path', ['key-id', 'key-file']],
  logout:    ['', 'Remove the local login for this environment'],
  search:    ['TEXT', 'Find series by keyword or ticker', ['limit']],
  markets:   ['', 'List open markets by series or event URL', ['series', 'event', 'limit', 'cursor']],
  market:    ['TICKER', 'Show quotes, rules and price increments'],
  book:      ['TICKER', 'Show YES and NO bids, best first', ['depth']],
  balance:   ['', 'Show available cash and portfolio value'],
  positions: ['', 'List nonzero positions', ['ticker', 'limit', 'cursor']],
  orders:    ['', 'List recent orders', ['status', 'ticker', 'limit', 'cursor']],
  order:     ['ORDER_ID', 'Inspect one order'],
  fills:     ['', 'List recent fills', ['ticker', 'limit', 'cursor']],
  buy:       ['TICKER yes|no', 'Buy with a limit price', ['count', 'price', 'tif', 'submit']],
  sell:      ['TICKER yes|no', 'Sell to reduce a position (immediate or cancel)', ['count', 'price', 'submit']],
  cancel:    ['ORDER_ID', 'Cancel a resting order', ['submit']],
};

function flagHelp(names) {
  return names.map(name => {
    const [arg, description] = flags[name];
    return `  ${('--' + name + (arg ? ' ' + arg : '')).padEnd(20)}${description}`;
  }).join('\n');
}

function help(command) {
  const footer = `Options\n${flagHelp(['live', 'json', 'help'])}

Buy, sell and cancel preview by default. Add --submit to send.
Use --live on each production command. Live writes require a terminal.`;
  if (command) {
    const [args, description, names = []] = commands[command];
    const trade = ['buy', 'sell'].includes(command) ? ' --count N --price USD' : '';
    const synopsis = [command, args].filter(Boolean).join(' ') + trade;
    return `kalshi ${synopsis} [options]\n\n${description}\n${flagHelp(names)}\n\n${footer}`;
  }
  const lines = Object.entries(commands).map(([name, [args, info]]) =>
    `  ${(name + ' ' + args).padEnd(24)}${info}`);
  return `kalshi <command> [options]\n\n${lines.join('\n')}\n\n${footer}

Examples
  kalshi markets --series KXBTC15M
  kalshi buy TICKER yes --count 1 --price 0.45
  kalshi orders --status resting
  kalshi <command> --help`;
}

function positiveInt(value, name, max) {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) {
    throw new Error(`--${name} must be an integer from 1 to ${max}.`);
  }
  return Number(value);
}

export function parse(argv) {
  const options = Object.fromEntries(Object.entries(flags).map(([name, [arg]]) =>
    [name, { type: arg ? 'string' : 'boolean' }]));
  options.help.short = 'h';
  const { positionals, values, tokens } = parseArgs({ args: argv, options, allowPositionals: true, tokens: true });
  const wantsHelp = positionals[0] === 'help';
  if (wantsHelp) positionals.shift();
  const [command, ...args] = positionals;
  if (command && !Object.hasOwn(commands, command)) throw new Error(`Unknown command "${command}". Try kalshi --help.`);
  if (!command || wantsHelp || values.help) return { help: help(command) };

  const [usage, , allowed = []] = commands[command];
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (seen.has(token.name)) throw new Error(`Duplicate --${token.name}.`);
    seen.add(token.name);
    if (!['live', 'json', ...allowed].includes(token.name)) {
      throw new Error(`--${token.name} is not valid with ${command}.`);
    }
  }
  if (args.length !== (usage ? usage.split(' ').length : 0)) throw new Error(help(command));
  if (['buy', 'sell'].includes(command) && (!values.price || !values.count)) {
    throw new Error(`Specify --count and --price in dollars. See kalshi ${command} --help.`);
  }
  if (allowed.includes('limit')) values.limit = positiveInt(values.limit ?? '20', 'limit', 1000);
  if (command === 'book') values.depth = positiveInt(values.depth ?? '5', 'depth', 100);
  if (values.status !== undefined && !['resting', 'executed', 'canceled'].includes(values.status)) {
    throw new Error('Choose --status resting, executed or canceled.');
  }
  return { command, args, options: values };
}
