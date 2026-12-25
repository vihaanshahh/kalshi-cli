import { randomUUID } from 'node:crypto';

const durations = { gtc: 'good_till_canceled', ioc: 'immediate_or_cancel', fok: 'fill_or_kill' };

export function ticker(value) {
  if (!/^[a-z0-9][a-z0-9._+-]*$/i.test(value ?? '')) throw new Error('Expected a market, event or series ticker.');
  return value.toUpperCase();
}

export function orderId(value) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(value ?? '') || value === 'batched') {
    throw new Error('Expected a single order ID.');
  }
  return value;
}

// Prices use ten-thousandths of a dollar and quantities use hundredths of a contract.
function units(input, places, label) {
  const [whole, fraction = ''] = String(input).split('.');
  if (!/^(?:\d+|\d*\.\d+)$/.test(input) || fraction.length > places) {
    throw new Error(`${label} must be a decimal with up to ${places} decimal places.`);
  }
  return BigInt(whole + fraction.padEnd(places, '0'));
}

function fixed(value, places) {
  const digits = value.toString().padStart(places + 1, '0');
  return digits.slice(0, -places) + '.' + digits.slice(-places);
}

export function limitOrder(action, symbol, side, options) {
  if (!['yes', 'no'].includes(side)) throw new Error('Choose yes or no.');
  const size = units(options.count, 2, '--count');
  const price = units(options.price, 4, '--price in dollars');
  if (size <= 0n) throw new Error('--count must be positive.');
  if (price <= 0n || price >= 10000n) throw new Error('--price must be between $0 and $1, e.g. 0.45.');

  const sell = action === 'sell';
  const tif = options.tif ?? (sell ? 'ioc' : 'gtc');
  if (!Object.hasOwn(durations, tif)) throw new Error('--tif must be gtc, ioc or fok.');
  if (sell && tif !== 'ioc') throw new Error('Reduce-only sells require --tif ioc.');

  // Kalshi quotes both sides on the YES book. Buying NO at $0.30 asks $0.70 for YES.
  const order = {
    ticker: ticker(symbol),
    side: (side === 'yes') !== sell ? 'bid' : 'ask',
    count: fixed(size, 2),
    price: fixed(side === 'yes' ? price : 10000n - price, 4),
    time_in_force: durations[tif],
    self_trade_prevention_type: 'taker_at_cross',
    client_order_id: randomUUID(),
    ...(sell && { reduce_only: true }),
  };
  return {
    action, side, price: fixed(price, 4),
    gross_at_limit_dollars: fixed(price * size, 6).replace(/0{1,4}$/, ''),
    order,
  };
}

export function checkMarket(market, order) {
  if (market?.ticker !== order.ticker) throw new Error('Market lookup did not match the requested ticker.');
  if (market.status !== 'active') throw new Error(`Market is ${market.status}. Only active markets can be traded.`);
  if (market.market_type !== 'binary' || units(market.notional_value_dollars, 4, 'Payout') !== 10000n) {
    throw new Error('Only binary markets with a $1 contract value are supported.');
  }

  const price = units(order.price, 4, 'YES price');
  const valid = market.price_ranges?.some(range => {
    const start = units(range.start, 4, 'Start');
    const end = units(range.end, 4, 'End');
    const step = units(range.step, 4, 'Step');
    return start <= price && price <= end && step > 0n && (price - start) % step === 0n;
  });
  if (!valid) throw new Error(`Invalid price increment. Check kalshi market ${order.ticker} for allowed ticks.`);
}
