"""Writes into generated/ what the browser version takes from the rest of the
repository: the bot, the code it shares with the desktop app and the page.

Usage: python3 prepare.py <model in models/, without extension>
"""

import json
import shutil
import sys
from array import array
from hashlib import sha256
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
GENERATED = HERE / "generated"
RULES = ("river_rule", "absent_rule")
"""Those that a manifest may ask for; policy.rs knows the first version of each one."""


def require(passed, problem):
    if not passed:
        sys.exit(f"browser/prepare.py: {problem}")


# --- The bot -------------------------------------------------------------------


def fields(message):
    """A protobuf message as {field number: [values]}; the values are numbers or bytes."""
    found, at = {}, 0

    def number():
        nonlocal at
        value = shift = 0
        while True:
            byte = message[at]
            at += 1
            value |= (byte & 127) << shift
            if byte < 128:
                return value
            shift += 7

    while at < len(message):
        key = number()
        kind = key & 7
        if kind == 0:
            value = number()
        else:
            size = number() if kind == 2 else {1: 8, 5: 4}[kind]
            value = message[at : at + size]
            at += size
        found.setdefault(key >> 3, []).append(value)
    return found


def network(model):
    """Layer sizes, input scale and weights of a network that `selfplay/export.py`
    wrote as ONNX. The weights go in the order of `Network::read` in policy.rs: those
    of every layer, input by input, and then its biases."""
    graph = fields(fields(model)[7][0])
    nodes = [fields(node) for node in graph[1]]
    operations = [node[4][0].decode() for node in nodes]
    hidden = ["Gemm", "Relu"] * operations.count("Relu")
    require(
        operations == ["Cast", "Mul", *hidden, "Gemm", "Slice", "Cast", "Where"],
        f"policy.rs no sabe calcular una red con esta estructura: {operations}",
    )
    tensors = {tensor[8][0]: tensor for tensor in map(fields, graph[5])}

    def floats(name):
        require(tensors[name][2] == [1], f"{name} no guarda números de 32 bits")
        return array("f", tensors[name][9][0])

    (scale,) = floats(nodes[1][1][1])
    sizes, weights = [], array("f")
    for node in nodes:
        if node[4] != [b"Gemm"]:
            continue
        _, matrix, bias = node[1]
        options = [(option[1], option.get(3)) for option in map(fields, node[5])]
        require(options == [([b"transB"], [1])], f"una capa tiene otras opciones: {options}")
        outputs, inputs = tensors[matrix][1]
        require(sizes[-1:] in ([], [inputs]), "las capas no encajan entre sí")
        sizes = [*(sizes or [inputs]), outputs]
        by_output = floats(matrix)
        for index in range(inputs):
            weights += by_output[index::inputs]
        weights += floats(bias)
    return sizes, scale, weights


def as_the_server_reads(text):
    """serde_json takes all the digits as one number and then moves the point, which
    can change the last digit."""
    mantissa, _, exponent = text.lower().partition("e")
    whole, _, decimals = mantissa.partition(".")
    shift = int(exponent or 0) - len(decimals)
    digits, power = float(int(whole + decimals)), float(f"1e{abs(shift)}")
    return digits * power if shift > 0 else digits / power


def passes_protocol(evaluation):
    """As `ModelEvaluation::passes_protocol` in the server."""

    def passes(group):
        results, total = group["opponents"], group["total"]
        return (
            group["id"] == "frozen_protocol"
            and len(results) == len({result["name"] for result in results}) == 7
            and all(result["tournaments"] >= 100_000 for result in results)
            and all(result["roi"] >= -0.05 for result in results)
            and total is not None
            and total["roi_low"] > 0
        )

    return any(map(passes, evaluation["groups"]))


def camel_case(value):
    if isinstance(value, list):
        return [camel_case(item) for item in value]
    if isinstance(value, dict):
        names = {key: key[0] + key.title().replace("_", "")[1:] for key in value}
        return {names[key]: camel_case(item) for key, item in value.items()}
    return value


def write_bot(model_name):
    folder = ROOT / "models"

    def read(kind):
        text = (folder / f"{model_name}.{kind}.json").read_text(encoding="utf-8")
        return json.loads(text, parse_float=as_the_server_reads)

    path = folder / f"{model_name}.manifest.json"
    require(path.exists(), f"falta models/{path.name}")
    manifest, manifest_sha256 = read("manifest"), sha256(path.read_bytes()).hexdigest()
    require(
        manifest["manifest_version"] == "agent_manifest.v2",
        f"la versión del navegador no juega con modelos {manifest['manifest_version']}",
    )
    rules = {name: manifest.get(name) for name in RULES}
    for name, rule in rules.items():
        require(rule in (None, f"{name}.v1"), f"policy.rs no sabe jugar con la regla {rule}")
    require("river_plan" not in manifest, "policy.rs todavía no sabe calcular la última ronda")
    require("small_bet" not in manifest, "policy.rs todavía no sabe hacer la apuesta pequeña")
    model = (folder / f"{model_name}.onnx").read_bytes()
    require(
        manifest["model_sha256"] == sha256(model).hexdigest(),
        f"models/{path.name} es de otro modelo",
    )

    # What the server answers to GET /api/models/onnx.
    answer = {
        "available": True,
        "backend": "onnxruntime-cpu",
        "agentId": manifest["agent_id"],
        "modelSha256": manifest["model_sha256"],
        "manifestSha256": manifest_sha256,
        "artifactStatus": manifest["artifact_status"],
        "trained": True,
        "strengthLabel": "experimental",
        "featureSchemaVersion": manifest["feature_schema_version"],
        "actionSchemaVersion": manifest["action_schema_version"],
        "error": None,
        "description": manifest["description"],
        "training": manifest["training"],
    }
    if (folder / f"{model_name}.evaluation.json").exists():
        evaluation = read("evaluation")
        if (
            evaluation["schema_version"] == "model_evaluation.v1"
            and evaluation["model_sha256"] == manifest["model_sha256"]
            and evaluation["manifest_sha256"] == manifest_sha256
        ):
            if not passes_protocol(evaluation):
                evaluation["strength_label"] = "experimental"
            answer["strengthLabel"] = evaluation["strength_label"]
            answer["evaluation"] = camel_case(evaluation)
        else:
            print(f"models/{model_name}.evaluation.json es de otro modelo y no se muestra.")
    (GENERATED / "model.json").write_text(json.dumps(answer), encoding="utf-8")

    sizes, scale, weights = network(model)
    (GENERATED / "bot.bin").write_bytes(weights.tobytes())
    asked = "\n".join(
        f"pub const {name.upper()}: Option<&str> = "
        + (f'Some("{rule}");' if rule else "None;")
        for name, rule in rules.items()
    )
    (GENERATED / "bot.rs").write_text(
        f"""\
// Written by browser/prepare.py from models/{model_name}.*
pub const AGENT_ID: &str = {json.dumps(manifest["agent_id"], ensure_ascii=False)};
pub const ARTIFACT_STATUS: &str = "{manifest["artifact_status"]}";
pub const STRENGTH_LABEL: &str = "{answer["strengthLabel"]}";
pub const MODEL_SHA256: &str = "{manifest["model_sha256"]}";
pub const MANIFEST_SHA256: &str = "{manifest_sha256}";
pub const LAYOUT_SHA256: &str = "{manifest["layout_sha256"]}";
pub const MINIMUM_PROBABILITY: f32 = {float(manifest["minimum_probability"])};
{asked}
pub const INPUT_SCALE: f32 = {scale};
pub const LAYER_SIZES: &[usize] = &{sizes};
pub const WEIGHTS: &[u8] = include_bytes!("bot.bin");
""",
        encoding="utf-8",
    )
    return manifest


# --- The code that is shared with the desktop app ------------------------------


def cut(name, first, end=None):
    """Takes a whole piece of a file of the server, from one line up to another."""
    text = (ROOT / "crates/poker-server/src" / name).read_text(encoding="utf-8")
    for line in filter(None, (first, end)):
        times = text.count(f"\n{line}\n")
        require(times == 1, f"{name} tiene {times} veces y no una la línea «{line}»")
    text = text[text.index(f"\n{first}\n") + 1 :]
    if end:
        text = text[: text.index(f"\n{end}\n") + 1]
    origin = f"// Written by browser/prepare.py from crates/poker-server/src/{name}\n"
    (GENERATED / name).write_text(origin + text, encoding="utf-8")


def write_shared_code():
    # See poker-web/Cargo.toml.
    (GENERATED / "crates").symlink_to("../../crates")
    cut("state.rs", "pub(crate) const SEATS: usize = 6;")
    cut("api.rs", "struct EvaluationComputation {", "fn now_utc() -> String {")


def write_version(manifest):
    """The page saves a game as its seed and its moves. Played again they lead to the
    same place only with the same bot and the same rules, whatever the page says."""
    bot = [manifest.get(name) for name in ("model_sha256", "minimum_probability", *RULES)]
    digest = sha256(json.dumps(bot).encode())
    for source in [
        *sorted((ROOT / "crates/poker-engine/src").rglob("*.rs")),
        *sorted((ROOT / "crates/poker-policy/src").rglob("*.rs")),
        ROOT / "crates/poker-policy/golden/river_rule.v1.json",
        HERE / "poker-web/src/policy.rs",
        GENERATED / "state.rs",
    ]:
        digest.update(sha256(source.read_bytes()).digest())
    version = json.dumps(digest.hexdigest()[:16])
    (GENERATED / "version.json").write_text(version, encoding="utf-8")


# --- The page ------------------------------------------------------------------


def write_page():
    """Copies the page of the app and changes only what a page without a server needs."""
    target = GENERATED / "app"
    unused = shutil.ignore_patterns("engine.ts", "layout.tsx", "page.tsx")
    shutil.copytree(ROOT / "app", target, ignore=unused)

    def change(name, *pairs):
        text = (target / name).read_text(encoding="utf-8")
        for old, new, times in pairs:
            found = text.count(old)
            require(found == times, f"app/{name} tiene {found} veces y no {times} este texto:\n{old}")
            text = text.replace(old, new)
        (target / name).write_text(text, encoding="utf-8")

    change(
        "PokerLab.tsx",
        ('import { connectionLost, EngineClient, EngineError, type NewGame } from "./engine";',
         'import { connectionLost, EngineClient, EngineError, type NewGame, storage } from "../../page/engine";', 1),
        ("sessionStorage.", "storage.", 5),
        ('checking: "Buscando motor"', 'checking: "Cargando el bot"', 1),
        ('connected: "Motor conectado"', 'connected: "Listo para jugar"', 1),
        ('unavailable: "Sin motor"', 'unavailable: "No se pudo cargar"', 1),
        ('const [draft, setDraft] = useState(EMPTY_DRAFT);',
         '''const [draft, setDraft] = useState<SetupDraft>(() => {
    try {
      return { ...EMPTY_DRAFT, ...JSON.parse(storage.getItem(SAVED_DRAFT) ?? "{}") as SetupDraft };
    } catch {
      return EMPTY_DRAFT;
    }
  });
  useEffect(() => storage.setItem(SAVED_DRAFT, JSON.stringify(draft)), [draft]);''', 1),
        ('import { EMPTY_DRAFT, Setup } from "./Setup";',
         'import { EMPTY_DRAFT, Setup, type SetupDraft } from "./Setup";', 1),
        ('const SAVED_GAME = "pokerlab.tournament";',
         '''const SAVED_GAME = "pokerlab.tournament";
/** Names and rivals of the last game, for the next one. */
const SAVED_DRAFT = "pokerlab.people";''', 1),
        ('<Standings game={game} onAgain={leaveGame} onDownload={() => void download(game.tournamentId)} />',
         '<Standings game={game} onAgain={leaveGame} />', 1),
        # A page inside a frame may not submit forms, not even to close a dialog.
        ('<form method="dialog"><button className="primary-button">Cerrar</button></form>',
         '<button type="button" className="primary-button" onClick={() => setDialog(null)}>Cerrar</button>', 1),
        ('<form method="dialog" className="button-row">\n            <button className="primary-button">Seguir jugando</button>',
         '<div className="button-row">\n            <button type="button" className="primary-button" onClick={() => setDialog(null)}>Seguir jugando</button>', 1),
        ('onPress={abandon}>Abandonar</SettledButton>\n          </form>',
         'onPress={abandon}>Abandonar</SettledButton>\n          </div>', 1),
        ('<p className="eyebrow">SIN MOTOR</p>', '<p className="eyebrow">NO SE PUDO CARGAR</p>', 1),
        ('<p>Inicia PokerLab con <code>scripts\\start-local.ps1</code> (en Linux, <code>bash scripts/start-local.sh</code>) y abre exactamente <code>http://127.0.0.1:3000</code>: con otra dirección, como <code>localhost</code>, el motor no acepta la conexión.</p>',
         '<p>Solo hace falta conexión para abrir la página; después todo se juega dentro de tu navegador.</p>', 1),
        ("La partida anterior ya no está en el motor.", "La partida anterior ya no se puede recuperar.", 1),
    )
    change(
        "Setup.tsx",
        ('from "./engine"', 'from "../../page/engine"', 1),
        ('"Buscando motor…"', '"Cargando el bot…"', 1),
    )
    change(
        "Standings.tsx",
        ("export function Standings({ game, onAgain, onDownload }: {", "export function Standings({ game, onAgain }: {", 1),
        ("  onDownload: () => void;\n", "", 1),
        ('        <button type="button" className="secondary-button" onClick={onDownload}>Descargar historial</button>\n', "", 1),
    )
    # Tailwind looks for class names by itself, but not in files that Git ignores.
    change("globals.css", ('@import "tailwindcss";', '@import "tailwindcss" source(none);\n@source "./*.tsx";', 1))


def main():
    require(len(sys.argv) == 2, "falta el nombre del modelo")
    shutil.rmtree(GENERATED, ignore_errors=True)
    GENERATED.mkdir()
    manifest = write_bot(sys.argv[1])
    write_shared_code()
    write_version(manifest)
    write_page()


if __name__ == "__main__":
    main()
