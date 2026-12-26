import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite, reports;

before(async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  vite = await createServer({
    root,
    configFile: false,
    appType: "custom",
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, ws: false, watch: null },
  });
  reports = await vite.ssrLoadModule("/app/Reports.tsx");
});
after(() => vite?.close());

const row = (name, tournaments, roi, cashRate = 0.8) => ({ name, tournaments, roi, roiLow: roi - 0.01, roiHigh: roi + 0.01, firstRate: 0.5, cashRate });
const protocol = { id: "frozen_protocol", title: "Protocolo congelado", description: "Torneos.", total: row("Todos", 700014, 1.6), opponents: [], references: [] };
const model = (strengthLabel, groups) => ({ available: true, trained: true, strengthLabel, evaluation: { strengthLabel, groups } });

/** The text of the tab, with a line for each cell. */
function tab(status) {
  const html = renderToStaticMarkup(createElement(reports.EvaluationReport, { model: status, test: { running: false, summary: null }, onTest: null }));
  return html.replace(/<[^>]+>/g, "\n").split("\n").filter(Boolean);
}

test("si el bot hace algo más que preguntarle a su red, la pestaña dice quién jugó cada parte", () => {
  const whole = {
    id: "whole_bot",
    title: "El bot completo",
    description: "Su red sola jugó todo.",
    total: row("El bot completo", 21000, 1.62),
    opponents: [row("Su red sola", 700014, 1.6), row("Lo que añade calcular", 21000, 0.014, -1e-17)],
    references: [],
  };
  const status = model("strong", [whole, protocol]);
  const shown = tab(status);
  assert.deepEqual(shown.filter((text) => ["Quién jugó", "Rivales"].includes(text)), ["Quién jugó", "Rivales"]);
  const added = shown.slice(shown.indexOf("Lo que añade calcular") + 1).slice(0, 4);
  assert.deepEqual(added, ["+1.4%", "+0.4% a +2.4%", "50.0%", "0.0%"]);
  const tournaments = shown.filter((text) => /^\d+,\d+$/.test(text));
  assert.deepEqual(tournaments, ["21,000", "700,014", "21,000", "700,014"]);
  assert.equal(reports.modelLabel(status), "Su red superó el protocolo completo, y el bot, su parte");
  assert.equal(reports.modelLabel(model("strong", [protocol])), "Superó el protocolo completo");
  assert.equal(reports.modelLabel(model("experimental", [whole, protocol])), "Experimental");
});
