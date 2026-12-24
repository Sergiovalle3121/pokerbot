const chips = new Intl.NumberFormat("es-MX");
const percent = new Intl.NumberFormat("es-MX", {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const signedPercent = new Intl.NumberFormat("es-MX", {
  style: "percent",
  maximumFractionDigits: 0,
  signDisplay: "exceptZero",
});

export function formatNumber(value: number): string {
  return chips.format(value);
}

export function formatPercent(value: number): string {
  return percent.format(value);
}

/** "+124 %" or "−8 %", for results where the sign is what matters. */
export function formatSignedPercent(value: number): string {
  return signedPercent.format(value);
}

export function formatPlace(place: number): string {
  return `${place}.º lugar`;
}
