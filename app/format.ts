const chips = new Intl.NumberFormat("es-MX");
const percent = new Intl.NumberFormat("es-MX", {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
  signDisplay: "negative",
});
const signedPercents = [0, 1].map((digits) => new Intl.NumberFormat("es-MX", {
  style: "percent",
  minimumFractionDigits: digits,
  maximumFractionDigits: digits,
  signDisplay: "exceptZero",
}));

export function formatNumber(value: number): string {
  return chips.format(value);
}

export function formatPercent(value: number): string {
  return percent.format(value);
}

/** "+124 %" or "−8 %", for results where the sign is what matters. With a digit more, "+1.4 %". */
export function formatSignedPercent(value: number, digits: 0 | 1 = 0): string {
  return signedPercents[digits].format(value);
}

export function formatPlace(place: number): string {
  return `${place}.º lugar`;
}
