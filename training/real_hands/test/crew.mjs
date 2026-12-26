// What the threads of zip.test.mjs do: wait, answer with a list of numbers, or go wrong.
import { threadId } from "node:worker_threads";
import { serve } from "../zip.mjs";

serve(({ plus }) => async ({ value, wait = 0, fails, stops }) => {
  if (wait > 0) await new Promise((resolve) => { setTimeout(resolve, wait); });
  if (fails) throw new Error("this job is wrong");
  if (stops) process.exit(3);
  return { value: value + plus, list: Float64Array.of(value, 0.5), inside: { more: [Uint8Array.of(value)] }, threadId };
});
