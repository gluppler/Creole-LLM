// Align decimal amounts as written by the host. Floating point addition can cross a 95% boundary.
function units(values) {
  const parts = values.map(value => {
    const [digits, exponent = 0] = String(value).split('e');
    const places = (digits.split('.')[1]?.length ?? 0) - Number(exponent);
    return [BigInt(digits.replace('.', '')), places];
  });
  const scale = Math.max(...parts.map(([, places]) => places));
  return { amounts: parts.map(([n, places]) => n * 10n ** BigInt(scale - places)), scale };
}

export function sumCosts(values) {
  const { amounts, scale } = units(values);
  const sum = amounts.reduce((a, b) => a + b, 0n);
  const result = Number(sum + 'e' + -scale);
  if (!Number.isFinite(result)) throw new Error('Cost overflow');
  const [total, ...terms] = units([result, ...values]).amounts;
  if (total !== terms.reduce((a, b) => a + b, 0n)) throw new Error('Reported cost loses precision');
  return result;
}

export function withinBudget(candidate, native) {
  const { amounts: [a, b] } = units([candidate, native]);
  return 20n * a <= b;
}
