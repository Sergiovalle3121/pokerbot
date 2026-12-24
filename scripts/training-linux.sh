# Uso: source scripts/training-linux.sh
# Prepara la terminal para entrenar y medir bots en Linux, por ejemplo en una sesión en la
# nube. La primera vez instala Python 3.12 con las versiones que entrenaron al bot
# incluido, compila el simulador para este procesador y crea la tabla de fuerza: unos tres
# minutos y 6 GB. Después, un segundo. No hace falta GPU.

pokerlab_training() {
    local repository venv
    repository=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd) || return 1
    source "$repository/scripts/onnxruntime-linux.sh" || return 1
    export POKERLAB_DATA_ROOT=$(realpath -m "${POKERLAB_DATA_ROOT:-$HOME/.local/share/pokerlab}")
    export POKERLAB_STRENGTH_TABLE=$POKERLAB_DATA_ROOT/strength_v1.bin
    export PYTHONPATH=$repository/training

    venv=$POKERLAB_DATA_ROOT/training-venv
    if [ ! -e "$venv/ready" ]; then
        command -v uv >/dev/null || python3 -m pip install --quiet uv || return 1
        uv venv --quiet --clear --python 3.12 "$venv" &&
            uv pip install --quiet --python "$venv/bin/python" \
                torch==2.16.0 numpy==2.5.5 onnx==1.24.0 onnxruntime==1.32.0 pytest==8.4.2 &&
            touch "$venv/ready" || return 1
    fi
    export PATH=$venv/bin:$PATH

    # En la carpeta que el entrenador mira primero, aparte de la compilación para cualquier equipo.
    RUSTFLAGS="-C target-cpu=native" cargo build --release --quiet -p poker-sim \
        --manifest-path "$repository/Cargo.toml" \
        --target-dir "${CARGO_TARGET_DIR:-$repository/target}/native" || return 1
    [ -e "$POKERLAB_STRENGTH_TABLE" ] || python -c "
from pokerlab_training.selfplay.simulator import LEARNER, Lineup, Simulator
Simulator([Lineup((LEARNER,) * 6)], tables=1, threads=$(nproc), seed=1).close()" || return 1

    # PyTorch y el simulador se turnan en los mismos núcleos: el hilo que espera debe dormir,
    # y la memoria que se libera en cada iteración debe quedarse en el proceso.
    export OMP_WAIT_POLICY=PASSIVE
    export MALLOC_TRIM_THRESHOLD_=8000000000 MALLOC_MMAP_THRESHOLD_=8000000000 MALLOC_TOP_PAD_=268435456
}

pokerlab_training
