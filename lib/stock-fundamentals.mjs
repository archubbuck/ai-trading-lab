const annualForms = new Set(['10-K', '10-K/A', '20-F', '20-F/A', '40-F', '40-F/A']);
const measures = [
  ['Revenue', ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet'], true],
  ['Net income', ['NetIncomeLoss', 'ProfitLoss'], true],
  ['Operating cash flow', ['NetCashProvidedByUsedInOperatingActivities'], true],
  ['Total assets', ['Assets'], false],
  ['Total liabilities', ['Liabilities'], false],
  ['Cash and equivalents', ['CashAndCashEquivalentsAtCarryingValue'], false]
];

export function annualFinancials(report) {
  const taxonomy = report?.facts?.['us-gaap'] ?? {};
  const matches = measures.map(([label, tags, duration]) => {
    const facts = tags.flatMap(tag => taxonomy[tag]?.units?.USD ?? [])
      .filter(fact => {
        if (!annualForms.has(fact.form) || !Number.isFinite(fact.val) ||
            !/^\d{4}-\d{2}-\d{2}$/.test(fact.end ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(fact.filed ?? '')) return false;
        const days = (Date.parse(fact.end) - Date.parse(fact.start)) / 86_400_000;
        return duration ? days >= 350 && days <= 380 : !fact.start;
      });
    return { label, facts };
  });
  const periods = [...new Set(matches.flatMap(({ facts }) => facts.map(fact => fact.end)))].sort().reverse().slice(0, 3);
  const rows = matches.map(({ label, facts }) => {
    const values = periods.map(period => {
      const candidates = facts.filter(fact => fact.end === period).sort((a, b) => b.filed.localeCompare(a.filed));
      return candidates[0]?.val ?? null;
    });
    return { label, values };
  }).filter(row => row.values.some(value => value !== null));
  return { periods, rows };
}

export function companyProfile(submission) {
  const address = submission?.addresses?.business;
  const website = /^https?:\/\//i.test(submission?.website ?? '') ? submission.website
    : /^[\w.-]+\.[a-z]{2,}(?:\/[^\s]*)?$/i.test(submission?.website ?? '') ? 'https://' + submission.website : null;
  return {
    industry: submission?.sicDescription ?? null,
    location: [address?.city, address?.stateOrCountryDescription || address?.stateOrCountry].filter(Boolean).join(', '),
    website,
    fiscalYearEnd: /^\d{4}$/.test(submission?.fiscalYearEnd ?? '')
      ? submission.fiscalYearEnd.slice(0, 2) + '/' + submission.fiscalYearEnd.slice(2) : null
  };
}
