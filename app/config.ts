import type { BlindLevel, TournamentConfig } from "./types";

const levels = [
  [10, 20], [15, 30], [25, 50], [40, 80], [60, 120],
  [100, 200], [150, 300], [250, 500], [400, 800],
  [600, 1200], [1000, 2000], [1500, 3000], [2500, 5000],
  [4000, 8000],
] as const;

export const SNG6_CONFIG: TournamentConfig = {
  schemaVersion: 1,
  id: "sng6_regular_65_35_v1",
  players: 6,
  startingStack: 1500,
  buyIn: 100,
  payouts: [390, 210],
  handsPerLevel: 12,
  blindLevels: levels.map(([smallBlind, bigBlind]) => ({
    smallBlind,
    bigBlind,
    ante: 0,
    hands: 12,
  })),
};

/** Blinds keep doubling after the last level of the table. */
export function blindLevelAt(index: number): BlindLevel {
  const fixed = SNG6_CONFIG.blindLevels[index];
  if (fixed) return fixed;
  const last = SNG6_CONFIG.blindLevels.at(-1)!;
  const multiplier = 2 ** (index - SNG6_CONFIG.blindLevels.length + 1);
  return {
    ...last,
    smallBlind: last.smallBlind * multiplier,
    bigBlind: last.bigBlind * multiplier,
  };
}
