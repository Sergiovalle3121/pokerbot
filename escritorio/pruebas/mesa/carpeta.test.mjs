// Dos dobles clics seguidos: las dos copias prueban la carpeta a la vez. Si se estorban, una se va a la de repuesto y salen
// dos bots, cada uno con su partida.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { PROGRAMA, carpetaNueva } from "./comun.mjs";

test("muchos a la vez eligen siempre la misma carpeta, y no dejan nada en ella", async () => {
  const datos = carpetaNueva(), repuesto = join(carpetaNueva(), "repuesto");
  const guion = `const { Disco } = await import(${JSON.stringify(pathToFileURL(join(PROGRAMA, "disco.mjs")).href)}); let otras = 0;
    for (let k = 0; k < 400; k++) if (new Disco({ carpetas: ${JSON.stringify([datos, repuesto])} }).carpeta !== ${JSON.stringify(datos)}) otras++;
    console.log(otras);`;
  const cuentan = await Promise.all(Array.from({ length: 4 }, () => new Promise((bien) => {
    const hijo = spawn(process.execPath, ["--input-type=module", "-e", guion], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    let dice = ""; hijo.stdout.on("data", (d) => { dice += d; }); hijo.once("exit", () => bien(dice.trim()));
  })));
  assert.deepEqual(cuentan, ["0", "0", "0", "0"]);
  assert.equal(existsSync(repuesto), false);
  assert.deepEqual(readdirSync(join(datos, "partidas")), []);
});
