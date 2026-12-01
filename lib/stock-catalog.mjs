const tickerPattern = /^[A-Z0-9][A-Z0-9.-]{0,19}$/;
const fold = value => value.normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase();
const words = value => fold(value).replace(/[^\p{Letter}\p{Number}]+/gu, ' ').trim().split(/\s+/u);
const tickerKey = value => value.toUpperCase().replace(/[.\s-]/g, '');

export function normalizeStockCatalog(rows) {
  if (!Array.isArray(rows) || rows.length > 30000) throw Error('Invalid stock catalog');
  const stocks = new Map();
  for (const row of rows) {
    if (row?.class !== 'us_equity' || row.status !== 'active') continue;
    const { symbol, name, exchange } = row;
    if (typeof symbol !== 'string' || !tickerPattern.test(symbol) ||
        typeof name !== 'string' || !name.trim() || name.length > 300 ||
        typeof exchange !== 'string' || !/^[A-Z0-9]{2,12}$/.test(exchange)) continue;
    if (stocks.has(symbol)) throw Error('Duplicate stock ticker');
    stocks.set(symbol, { symbol, name: name.trim(), exchange });
  }
  if (!stocks.size) throw Error('Stock catalog is empty');
  return [...stocks.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

export function findStock(catalog, ticker) {
  const symbol = ticker.trim().toUpperCase();
  if (!tickerPattern.test(symbol)) return null;
  const exact = catalog.find(stock => stock.symbol === symbol);
  if (exact) return exact;
  const aliases = catalog.filter(stock => tickerKey(stock.symbol) === tickerKey(symbol));
  return aliases.length === 1 ? aliases[0] : null;
}

export function searchStocks(catalog, query, limit = 25) {
  const text = query.trim();
  if (!text) return { matches: [], total: 0 };
  const ticker = tickerKey(text);
  const parts = words(text);
  const matches = [];
  for (const stock of catalog) {
    const nameParts = words(stock.name);
    const symbol = tickerKey(stock.symbol);
    let rank;
    if (stock.symbol.toUpperCase() === text.toUpperCase()) rank = 0;
    else if (ticker && symbol === ticker) rank = 1;
    else if (parts[0] && nameParts.join(' ').startsWith(parts.join(' '))) rank = 2;
    else if (ticker && symbol.startsWith(ticker)) rank = 3;
    else if (parts[0] && parts.every(part => nameParts.some(word => part.length === 1 ? word === part : word.startsWith(part)))) rank = 4;
    else continue;
    matches.push({ stock, rank });
  }
  matches.sort((a, b) => a.rank - b.rank || a.stock.symbol.localeCompare(b.stock.symbol));
  return { matches: matches.slice(0, limit).map(item => item.stock), total: matches.length };
}

export function normalizeStockCloses(payload, symbol, today) {
  if (payload?.symbol !== symbol || (payload.bars !== null && !Array.isArray(payload.bars))) {
    throw Error('Invalid stock prices');
  }
  const closes = new Map();
  for (const bar of payload.bars ?? []) {
    if (typeof bar?.t !== 'string' || !Number.isFinite(Date.parse(bar.t)) ||
        !Number.isFinite(bar.c) || bar.c <= 0) continue;
    const date = new Date(bar.t).toISOString().slice(0, 10);
    if (date < today) closes.set(date, bar.c);
  }
  return [...closes].sort(([a], [b]) => b.localeCompare(a)).slice(0, 5);
}
