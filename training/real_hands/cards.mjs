// Which hand beats which. A card is a number from 0 to 51, suit x 13 + rank: clubs, diamonds, hearts and spades, from
// the two to the ace.

// The cards of a suit are the bits of a number. These tables say of each one how many there are, which is the highest,
// which are the five highest, and where its straight ends.
const COUNT = new Uint8Array(8192), TOP = new Uint16Array(8192), FIVE = new Uint16Array(8192), STRAIGHT = new Uint8Array(8192);
for (let set = 1; set < 8192; set++) {
  COUNT[set] = COUNT[set >> 1] + (set & 1);
  TOP[set] = 1 << (31 - Math.clz32(set));
  let best = set;
  while (COUNT[best] > 5) best &= best - 1;
  FIVE[set] = best;
  const low = (set << 1) | (set >> 12); // the ace also goes before the two
  const run = low & (low >> 1) & (low >> 2) & (low >> 3) & (low >> 4);
  STRAIGHT[set] = run === 0 ? 0 : 35 - Math.clz32(run);
}

/** The value of five to seven cards, given suit by suit: the highest wins and the same one ties. */
export function valueOf(clubs, diamonds, hearts, spades) {
  const flush = COUNT[clubs] >= 5 ? clubs : COUNT[diamonds] >= 5 ? diamonds : COUNT[hearts] >= 5 ? hearts : COUNT[spades] >= 5 ? spades : 0;
  if (flush !== 0) return STRAIGHT[flush] > 0 ? (8 << 26) | STRAIGHT[flush] : (5 << 26) | FIVE[flush];
  const all = clubs | diamonds | hearts | spades;
  const oneBlack = clubs ^ diamonds, twoBlack = clubs & diamonds, oneRed = hearts ^ spades, twoRed = hearts & spades;
  const odd = oneBlack ^ oneRed, two = twoBlack ^ twoRed ^ (oneBlack & oneRed);
  const four = twoBlack & twoRed, threes = odd & two, pairs = two & ~odd;
  if (four !== 0) return (7 << 26) | (four << 13) | TOP[all ^ four];
  if (threes !== 0) {
    const three = TOP[threes], filling = (threes ^ three) | pairs;
    if (filling !== 0) return (6 << 26) | (three << 13) | TOP[filling];
  }
  if (STRAIGHT[all] > 0) return (4 << 26) | STRAIGHT[all];
  if (threes !== 0) {
    const others = all ^ threes, first = TOP[others];
    return (3 << 26) | (threes << 13) | first | TOP[others ^ first];
  }
  if (pairs !== 0) {
    const high = TOP[pairs];
    if (pairs !== high) {
      const both = high | TOP[pairs ^ high];
      return (2 << 26) | (both << 13) | TOP[all ^ both];
    }
    const others = all ^ high, first = TOP[others], second = TOP[others ^ first];
    return (1 << 26) | (high << 13) | first | second | TOP[others ^ first ^ second];
  }
  return FIVE[all];
}

/** The same, from a list of cards. */
export function handValue(cards) {
  const suits = [0, 0, 0, 0];
  for (const card of cards) suits[(card / 13) | 0] |= 1 << card % 13;
  return valueOf(suits[0], suits[1], suits[2], suits[3]);
}
