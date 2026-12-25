#!/usr/bin/env python3
"""Uso: python entrenamiento/media_de_pesos.py <salida.pt> <checkpoint.pt> <versión.pt>...

Escribe un checkpoint cuya red es la media de los pesos de esas versiones. El crítico y todo
lo demás son los del checkpoint. No hay que entrenar nada, pero no es lo mismo que promediar
cómo juegan, que es lo que hace `selfplay.distill`: puede salir peor, y hay que medirlo.
"""

import sys
from pathlib import Path

import torch


def main(output, checkpoint, *versions):
    read = lambda path: torch.load(path, map_location="cpu", weights_only=True)
    state, networks = read(checkpoint), [read(version) for version in versions]
    if not networks or any(network.keys() != state["average"].keys() for network in networks):
        sys.exit("Las versiones tienen que ser de la misma red, y al menos una.")
    average = {
        name: torch.stack([network[name].double() for network in networks]).mean(dim=0).to(value.dtype)
        for name, value in state["average"].items()
    }
    state["average"], state["policy"] = average, {name: value.clone() for name, value in average.items()}
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    torch.save(state, output)
    print(f"{output}: la media de {len(networks)} versiones")


if __name__ == "__main__":
    main(*sys.argv[1:]) if len(sys.argv) > 3 else sys.exit(__doc__)
