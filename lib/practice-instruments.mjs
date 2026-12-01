export const units = 100_000_000;
export const assetLabels = { stock: 'Stock', crypto: 'Crypto', property: 'Real estate' };

export const cryptoInstruments = [
  { id: 'crypto:btc-usd', kind: 'crypto', symbol: 'BTC/USD', name: 'Bitcoin', aliases: 'BTC XBT', example: 97000 },
  { id: 'crypto:eth-usd', kind: 'crypto', symbol: 'ETH/USD', name: 'Ethereum', aliases: 'ETH Ether', example: 3400 }
];

export const propertyInstruments = [
  { id: 'property:grand-lake', kind: 'property', name: '5500 Grand Lake Dr, San Antonio, TX 78244', example: 245000 },
  { id: 'property:angus', kind: 'property', name: '11007 Angus Rd, Austin, TX 78759', example: 510000 }
];

export const additionalInstruments = [...cryptoInstruments, ...propertyInstruments];
export const stockInstrument = stock => ({ ...stock, id: 'stock:' + stock.symbol.toLowerCase(), kind: 'stock' });
export const instrumentSlug = id => id.replace(':', '-');
export const instrumentUrl = id => id.startsWith('stock:') ? '/stocks/' + encodeURIComponent(id.slice(6).toUpperCase()) : '/stocks/assets/' + instrumentSlug(id);
export const quantityLabel = (id, atoms) => id.startsWith('property:')
  ? (Number(atoms) / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 6 }) + '%'
  : (Number(atoms) / units).toLocaleString('en-US', { maximumFractionDigits: 8 });
export const assetName = id => additionalInstruments.find(item => item.id === id)?.name ?? id.slice(6).toUpperCase();

export function fixtureHistory(instrument) {
  const values = instrument.kind === 'property' ? [.99, 1.01, 1] : [.96, .99, .97, 1.02, 1];
  return values.map((factor, index) => ({
    date: new Date(Date.UTC(2025, 0, 6 + index * (instrument.kind === 'property' ? 14 : 1))).toISOString().slice(0, 10),
    close: Math.round(instrument.example * factor * 100) / 100
  }));
}

export function fixtureExecution(instrument, side, price, now = new Date()) {
  const spread = instrument.kind === 'property' ? 0 : side === 'buy' ? .0005 : -.0005;
  return {
    instrumentId: instrument.id, priceUsd: (price * (1 + spread)).toFixed(8),
    quantityIncrementAtoms: instrument.kind === 'stock' ? String(units) : '1',
    source: 'Demo pricing', observationId: instrument.id + ':demo',
    observedAt: now.toISOString(), filledAt: now.toISOString()
  };
}
