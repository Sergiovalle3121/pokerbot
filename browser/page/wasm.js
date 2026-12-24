/** Opens the engine. The function it returns runs a command and gives its answer,
 *  both as JSON text. */
export async function open(engine) {
  const { instance } = await WebAssembly.instantiate(engine, {});
  const { memory, load, reserve, call } = instance.exports;
  if (load() !== 1) throw new Error("The bot does not belong to this engine.");
  return (command) => {
    const bytes = new TextEncoder().encode(command);
    const message = reserve(bytes.length);
    new Uint8Array(memory.buffer, message, bytes.length).set(bytes);
    const answer = call(message, bytes.length);
    const length = new DataView(memory.buffer, answer, 4).getUint32(0, true);
    return new TextDecoder().decode(new Uint8Array(memory.buffer, answer + 4, length));
  };
}
