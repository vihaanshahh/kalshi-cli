// Keep external data from injecting terminal controls or extra table rows.
export function plain(value) {
  return String(value).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
}

function cell(value) {
  return plain(value ?? '—').replace(/\s+/g, ' ').trim();
}

function usd(value) {
  if (value == null) return '—';
  return '$' + cell(value).replace(/(\.\d{2}\d*?)0+$/, '$1');
}

function table(headers, rows) {
  if (!rows.length) return 'No results.';
  const lines = [headers, ...rows].map(row => row.map(cell));
  const widths = headers.map((_, i) => Math.max(...lines.map(line => line[i].length)));
  return lines.map(line => line.map((v, i) => v.padEnd(widths[i])).join('  ').trimEnd()).join('\n');
}

function label(title, outcome) {
  return [title, outcome].filter(Boolean).map(cell).join(' · ');
}

function orderTable(orders) {
  return table(['ORDER ID', 'STATUS', 'MARKET', 'BOOK', 'YES PRICE', 'FILLED', 'LEFT'],
    orders.map(o => [o.order_id, o.status, o.ticker, o.book_side, usd(o.yes_price_dollars), o.fill_count_fp, o.remaining_count_fp]));
}

export function previewText(plan) {
  const { order: o, action } = plan;
  if (action === 'cancel') return `Cancel order ${cell(o.order_id)}\n${orderTable([o])}`;
  return [
    `${action.toUpperCase()} ${o.count} ${plan.side.toUpperCase()} at ${usd(plan.price)} each on ${o.ticker}`,
    label(plan.title, plan.yes_sub_title && `YES: ${plan.yes_sub_title}`),
    `${o.time_in_force.replaceAll('_', ' ')}${o.reduce_only ? ', reduce only' : ''} · YES ${o.side} at ${usd(o.price)}`,
    `Full quantity at limit, before fees  ${usd(plan.gross_at_limit_dollars)}`,
  ].filter(Boolean).join('\n');
}

function marketDetails(m) {
  return [
    `${cell(m.ticker)} · ${cell(m.status)} · closes ${cell(m.close_time)}`,
    label(m.title, m.yes_sub_title),
    `YES bid / ask  ${usd(m.yes_bid_dollars)} / ${usd(m.yes_ask_dollars)}`,
    `NO  bid / ask  ${usd(m.no_bid_dollars)} / ${usd(m.no_ask_dollars)}`,
    `Last trade     ${usd(m.last_price_dollars)}`,
    `Price ticks    ${m.price_ranges.map(r => `${usd(r.step)} from ${usd(r.start)} to ${usd(r.end)}`).join(', ')}`,
    '', cell(m.rules_primary), cell(m.rules_secondary),
  ].join('\n').trim();
}

function book({ yes_dollars, no_dollars }) {
  const desc = levels => [...(levels ?? [])].sort((a, b) => Number(b[0]) - Number(a[0]));
  const yes = desc(yes_dollars);
  const no = desc(no_dollars);
  const rows = Array.from({ length: Math.max(yes.length, no.length) }, (_, i) =>
    [usd(yes[i]?.[0]), yes[i]?.[1], usd(no[i]?.[0]), no[i]?.[1]]);
  return table(['YES BID', 'COUNT', 'NO BID', 'COUNT'], rows);
}

function page(title, data, body) {
  const next = data.cursor ? `\nNext page with --cursor ${cell(data.cursor)}` : '';
  return `${title}\n${body}${next}`;
}

export function format(command, data, live) {
  if (data.preview) return `Preview only · add --submit to send\n${previewText(data)}`;
  switch (command) {
    case 'login': return 'Logged in. Balance access verified.';
    case 'logout': return 'Local login removed. Your private key and Kalshi API key are unchanged.';
    case 'search':
      return `${data.total} matching series · use kalshi markets${live ? ' --live' : ''} --series SERIES\n` +
        table(['SERIES', 'CATEGORY', 'FREQUENCY', 'TITLE'],
          data.series.map(s => [s.ticker, s.category, s.frequency, s.title]));
    case 'markets':
      return page('Open markets', data, table(['TICKER', 'STATUS', 'YES BID', 'YES ASK', 'NO ASK', 'MARKET'],
        data.markets.map(m => [m.ticker, m.status, usd(m.yes_bid_dollars), usd(m.yes_ask_dollars),
          usd(m.no_ask_dollars), label(m.title, m.yes_sub_title)])));
    case 'market': return marketDetails(data.market);
    case 'book': return 'Order book\n' + book(data.orderbook_fp);
    case 'balance': {
      const money = field => data[field + '_dollars'] ?? (data[field] == null ? null : (data[field] / 100).toFixed(2));
      return `Available cash  ${usd(money('balance'))}\nPortfolio value       ${usd(money('portfolio_value'))}`;
    }
    case 'positions':
      return page('Positions · positive YES, negative NO', data, table(['MARKET', 'NET', 'EXPOSURE', 'REALIZED P&L', 'FEES'],
        data.market_positions.map(m => [m.ticker, m.position_fp, usd(m.market_exposure_dollars),
          usd(m.realized_pnl_dollars), usd(m.fees_paid_dollars)])));
    case 'orders': return page('Orders', data, orderTable(data.orders));
    case 'order': return `Order details\n${orderTable([data.order])}\nClient order ID  ${cell(data.order.client_order_id)}`;
    case 'fills':
      return page('Fills', data, table(['TIME', 'MARKET', 'BOOK', 'YES PRICE', 'COUNT', 'ORDER ID'],
        data.fills.map(f => [f.created_time, f.ticker ?? f.market_ticker, f.book_side,
          usd(f.yes_price_dollars), f.count_fp, f.order_id])));
    case 'cancel': return `Canceled ${cell(data.order_id)} · reduced by ${cell(data.reduced_by)} contracts`;
    case 'buy':
    case 'sell':
      return `Order ${cell(data.order_id)} · filled ${cell(data.fill_count)} · remaining ${cell(data.remaining_count)}`;
  }
}
