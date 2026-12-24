// Runs the engine away from the page, so that nothing freezes while the bots play.
import { open } from "./wasm.js";

let call = null;
let queue = [];

function answer({ id, command }) {
  try {
    self.postMessage({ id, text: call(command) });
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
}

self.onmessage = ({ data }) => {
  if (data.engine) {
    open(data.engine).then((opened) => {
      call = opened;
    }).catch(() => undefined).then(() => {
      const waiting = queue;
      queue = null;
      waiting.forEach(answer);
    });
  } else if (queue) {
    queue.push(data);
  } else {
    answer(data);
  }
};
