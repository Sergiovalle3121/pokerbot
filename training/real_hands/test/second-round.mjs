// The second round inside a thread, for tally.test.mjs: it counts a batch and gives its sums.
import { parseFile } from "../phh.mjs";
import { Players } from "../players.mjs";
import { Tally } from "../tally.mjs";
import { serve, textsOf, Zip } from "../zip.mjs";

serve(({ path, players: shared }) => {
  const zip = new Zip(path), players = Players.open(shared);
  return (batch) => {
    const tally = new Tally(players, batch);
    for (const [file, text] of textsOf(zip, batch, () => {})) for (const hand of parseFile(text, { file: file.name })) tally.add(hand);
    return tally.result();
  };
});
