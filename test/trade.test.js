import assert from 'node:assert/strict';
import test from 'node:test';
import { parse } from '../src/args.js';
import { checkMarket, limitOrder, orderId, ticker } from '../src/trade.js';

const options = { count: '2.35', price: '0.027' };

for (const [action, side, book, yesPrice] of [
  ['buy', 'yes', 'bid', '0.0270'],
  ['buy', 'no', 'ask', '0.9730'],
  ['sell', 'yes', 'ask', '0.0270'],
  ['sell', 'no', 'bid', '0.9730'],
]) {
  test(`${action} ${side} maps exactly to a YES ${book}`, () => {
    const plan = limitOrder(action, 'test-x', side, options);
    assert.equal(plan.gross_at_limit_dollars, '0.06345');
    assert.equal(plan.price, '0.0270');
    assert.match(plan.order.client_order_id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(plan.order, {
      ticker: 'TEST-X',
      count: '2.35',
      side: book,
      price: yesPrice,
      client_order_id: plan.order.client_order_id,
      self_trade_prevention_type: 'taker_at_cross',
      time_in_force: action === 'sell' ? 'immediate_or_cancel' : 'good_till_canceled',
      ...(action === 'sell' && { reduce_only: true }),
    });
  });
}

test('validate price, side, count and time in force without rounding', () => {
  const buy = opts => limitOrder('buy', 'X', 'yes', { ...options, ...opts });
  for (const price of [undefined, '', '1', '40', '.00001', '-.5', 'NaN', '1e-3', '0']) {
    assert.throws(() => buy({ price }), /price/);
  }
  for (const count of [undefined, '0', '0.001', '-1', '1e6']) {
    assert.throws(() => buy({ count }), /count/);
  }
  assert.equal(buy({ price: '.5', count: '1', tif: 'fok' }).gross_at_limit_dollars, '0.50');
  assert.equal(buy({ tif: 'ioc' }).order.time_in_force, 'immediate_or_cancel');
  assert.equal(buy({ tif: 'fok' }).order.time_in_force, 'fill_or_kill');
  assert.throws(() => buy({ tif: 'oops' }), /tif/);
  assert.throws(() => limitOrder('buy', 'X', 'maybe', options), /yes or no/);
  assert.throws(() => limitOrder('sell', 'X', 'yes', { ...options, tif: 'gtc' }), /ioc/);
});

test('validate active market, payout, ticker and variable tick sizes in YES prices', () => {
  const market = {
    ticker: 'X', status: 'active', market_type: 'binary', notional_value_dollars: '1.0000',
    price_ranges: [
      { start: '0', end: '0.1', step: '0.001' },
      { start: '0.1', end: '0.9', step: '0.01' },
      { start: '0.9', end: '1', step: '0.001' },
    ],
  };
  const { order } = limitOrder('buy', 'X', 'no', options);
  checkMarket(market, order);
  checkMarket(market, { ...order, price: '0.1000' });
  assert.throws(() => checkMarket(market, { ...order, price: '0.5270' }), /increment/);
  for (const change of [{ ticker: 'Y' }, { status: 'closed' }, { notional_value_dollars: '5' }, { price_ranges: [] }]) {
    assert.throws(() => checkMarket({ ...market, ...change }, order));
  }
});

test('unsafe paths, duplicate flags and unexpected arguments fail closed', () => {
  for (const value of ['../orders', 'x?test', '', '.', '..', 'a/b', '#']) {
    assert.throws(() => ticker(value));
    assert.throws(() => orderId(value));
  }
  for (const args of [
    'buy X yes --price .20 --price .40', 'cancel', 'cancel batched extra',
    'sell X no --tif gtc', 'balance --submit', 'buy X no --submit=false',
    'orders --limit 0', 'book X --depth 101', 'markets --live --live', 'order X --unknown',
  ]) assert.throws(() => parse(args.split(' ')), args);
});
