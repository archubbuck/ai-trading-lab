export const stockSymbol = /^[A-Z][A-Z0-9.-]{0,14}$/;

export function normalizeStocks(assets) {
  if (!Array.isArray(assets)) throw Error('Invalid stock directory');
  const stocks = new Map();
  for (const asset of assets) {
    if (asset?.class !== 'us_equity' || asset.status !== 'active' || !stockSymbol.test(asset.symbol ?? '')) continue;
    const name = typeof asset.name === 'string' ? asset.name.trim() : '';
    if (!name || name.length > 300) continue;
    stocks.set(asset.symbol, {
      symbol: asset.symbol, name, exchange: typeof asset.exchange === 'string' ? asset.exchange.slice(0, 30) : ''
    });
  }
  if (!stocks.size) throw Error('Empty stock directory');
  return [...stocks.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

const searchable = value => value.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

export function searchStocks(stocks, query) {
  const raw = query.trim().toUpperCase();
  const name = searchable(raw);
  if (!raw) return stocks;
  if (!name) return [];
  const terms = name.split(' ');
  return stocks.flatMap(stock => {
    const company = searchable(stock.name);
    const ticker = searchable(stock.symbol);
    const rank = stock.symbol === raw || ticker === name ? 0
      : stock.symbol.startsWith(raw) ? 1
      : company.startsWith(name) ? 2
      : terms.every(term => company.includes(term)) ? 3 : -1;
    return rank < 0 ? [] : [{ stock, rank }];
  }).sort((a, b) => a.rank - b.rank).map(match => match.stock);
}

export function stockPrices(bars) {
  if (!Array.isArray(bars)) return [];
  return bars.flatMap(bar => {
    if (typeof bar?.t !== 'string' || !Number.isFinite(Date.parse(bar.t)) ||
        !Number.isFinite(bar.c) || bar.c <= 0) return [];
    return [{ date: bar.t.slice(0, 10), close: bar.c }];
  }).sort((a, b) => a.date.localeCompare(b.date));
}
