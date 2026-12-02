// Delivery payouts are numbers with no cent-only restriction. Interpret each
// stored number by its shortest round-trippable decimal, using integer cents
// when possible and extending the scale for sub-cent values.
export interface Decimal {
  units: bigint;
  scale: number;
}

export function decimal(value: number): Decimal {
  const [mantissa, exponent = "0"] = value.toString().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const places = fraction.length - Number(exponent);
  const scale = Math.max(2, places);
  return { units: BigInt(whole + fraction) * 10n ** BigInt(scale - places), scale };
}

export function addMoney(a: Decimal, b: Decimal): Decimal {
  const scale = Math.max(a.scale, b.scale);
  return { units: a.units * 10n ** BigInt(scale - a.scale) + b.units * 10n ** BigInt(scale - b.scale), scale };
}

export function subtractMoney(a: Decimal, b: Decimal) {
  return addMoney(a, { units: -b.units, scale: b.scale });
}

export function multiplyMoney(amount: Decimal, factor: bigint): Decimal {
  return { units: amount.units * factor, scale: amount.scale };
}

export function decimalNumber({ units, scale }: Decimal) {
  return Number(`${units}e-${scale}`);
}

export function totalMoney(values: Decimal[]) {
  return values.length ? values.reduce(addMoney) : null;
}

export function recordedMoney(values: number[]) {
  return totalMoney(values.map(decimal));
}

const millisecondsPerHour = 3_600_000n;
export function hourly(amount: Decimal | null, milliseconds: bigint) {
  if (amount === null || milliseconds <= 0n) return null;
  const result = decimalNumber(multiplyMoney(amount, millisecondsPerHour)) / Number(milliseconds);
  return Number.isFinite(result) ? result : null;
}

export function hourlyChange(previous: Decimal, previousMilliseconds: bigint, recent: Decimal, recentMilliseconds: bigint) {
  // Compare rates before conversion to numbers, using the exact elapsed durations.
  return hourly(subtractMoney(multiplyMoney(recent, previousMilliseconds), multiplyMoney(previous, recentMilliseconds)),
    recentMilliseconds * previousMilliseconds);
}
