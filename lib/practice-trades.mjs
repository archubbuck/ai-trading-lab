// Both quantities and USD prices use eight decimal places. Cash uses cents.
const unitsPerAsset = 100_000_000n;
const priceUnitsPerCent = unitsPerAsset / 100n;
const valueUnitsPerCent = unitsPerAsset * priceUnitsPerCent;
const maxCash = BigInt(Number.MAX_SAFE_INTEGER);

function unsignedInteger(value) {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,23})$/.test(value);
}

function usdPriceUnits(price) {
  if (typeof price !== 'string' || !/^(0|[1-9][0-9]{0,8})(\.[0-9]{1,8})?$/.test(price)) return 0n;
  const [dollars, fractional = ''] = price.split('.');
  return BigInt(dollars) * unitsPerAsset + BigInt(fractional.padEnd(8, '0'));
}

export function practiceOrder(input) {
  if (!input || typeof input !== 'object') return null;
  const { id, revision, instrumentId, side } = input;
  if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ||
      !Number.isSafeInteger(revision) || revision < 0 ||
      typeof instrumentId !== 'string' || !/^[a-z][a-z0-9:._-]{0,95}$/.test(instrumentId)) return null;

  const order = { id: id.toLowerCase(), revision, instrumentId, side };
  if (side === 'buy' && Number.isSafeInteger(input.budgetCents) && input.budgetCents > 0) {
    return { ...order, budgetCents: input.budgetCents };
  }
  if (side === 'sell' && input.sellAll === true && input.quantityAtoms == null) {
    return { ...order, sellAll: true };
  }
  if (side === 'sell' && unsignedInteger(input.quantityAtoms) && input.quantityAtoms !== '0' && !input.sellAll) {
    return { ...order, quantityAtoms: input.quantityAtoms };
  }
  return null;
}

// Execution inputs are supplied by the server after applying instrument and pricing policy.
export function applyPracticeTrade(account, order, execution) {
  if (!execution || execution.instrumentId !== order.instrumentId ||
      !unsignedInteger(execution.quantityIncrementAtoms) ||
      typeof execution.source !== 'string' || !execution.source ||
      typeof execution.observationId !== 'string' || !execution.observationId ||
      typeof execution.observedAt !== 'string' || !Number.isFinite(Date.parse(execution.observedAt)) ||
      typeof execution.filledAt !== 'string' || !Number.isFinite(Date.parse(execution.filledAt))) {
    return null;
  }

  const step = BigInt(execution.quantityIncrementAtoms);
  const price = usdPriceUnits(execution.priceUsd);
  if (step <= 0n || price <= 0n) return null;

  const positions = account.positions ?? [];
  const position = positions.find(item => item.instrumentId === order.instrumentId);
  const held = BigInt(position?.quantityAtoms ?? '0');
  const cash = BigInt(account.cash);
  let quantity;
  let total;
  let remainingCash;
  let remainingQuantity;

  if (order.side === 'buy') {
    const budget = BigInt(order.budgetCents);
    if (budget > cash) return null;
    quantity = budget * valueUnitsPerCent / (price * step) * step;
    total = (quantity * price + valueUnitsPerCent - 1n) / valueUnitsPerCent;
    remainingCash = cash - total;
    remainingQuantity = held + quantity;
  } else {
    quantity = order.sellAll ? held : BigInt(order.quantityAtoms);
    if (quantity > held || (!order.sellAll && quantity % step !== 0n)) return null;
    total = quantity * price / valueUnitsPerCent;
    if (!order.sellAll && total === 0n) return null;
    remainingCash = cash + total;
    remainingQuantity = held - quantity;
  }

  if (quantity <= 0n || remainingCash > maxCash || !unsignedInteger(String(remainingQuantity))) return null;

  const nextPositions = positions.filter(item => item.instrumentId !== order.instrumentId);
  if (remainingQuantity > 0n) {
    nextPositions.push({ instrumentId: order.instrumentId, quantityAtoms: String(remainingQuantity) });
  }

  const receipt = {
    orderId: order.id,
    revision: account.revision + 1,
    instrumentId: order.instrumentId,
    side: order.side,
    quantityAtoms: String(quantity),
    totalCents: Number(total),
    priceUsd: execution.priceUsd,
    source: execution.source,
    observationId: execution.observationId,
    observedAt: execution.observedAt,
    filledAt: execution.filledAt
  };
  return {
    account: { ...account, cash: Number(remainingCash), positions: nextPositions, revision: account.revision + 1 },
    receipt
  };
}
