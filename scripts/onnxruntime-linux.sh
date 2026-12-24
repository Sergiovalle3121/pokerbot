# Uso: source scripts/onnxruntime-linux.sh
# Prepara la terminal para compilar, probar y ejecutar el motor en Linux. Al compilar, el
# motor descarga ONNX Runtime de un servidor que las sesiones en la nube suelen tener
# bloqueado; el paquete de Python trae la misma biblioteca en la misma versión. Da igual
# para qué versión de Python sea el paquete, porque aquí solo se extrae la biblioteca.

pokerlab_onnxruntime() {
    [ -z "${ORT_LIB_PATH:-}" ] || return 0
    local version=1.28.0 folder download
    folder=$(realpath -m "${POKERLAB_DATA_ROOT:-$HOME/.local/share/pokerlab}")/onnxruntime-$version
    if [ ! -e "$folder/libonnxruntime.so" ]; then
        download=$(mktemp -d) &&
            python3 -m pip download --quiet --no-deps --only-binary=:all: --python-version 3.12 --dest "$download" "onnxruntime==$version" &&
            python3 -m zipfile -e "$download"/onnxruntime-*.whl "$download" &&
            mkdir -p "$folder" &&
            cp "$download/onnxruntime/capi/libonnxruntime.so.$version" "$folder/libonnxruntime.so.1" &&
            ln -s libonnxruntime.so.1 "$folder/libonnxruntime.so" &&
            rm -r "$download" || {
            echo "No se pudo preparar ONNX Runtime $version en $folder." >&2
            return 1
        }
    fi
    export ORT_LIB_PATH=$folder ORT_PREFER_DYNAMIC_LINK=1
    export LD_LIBRARY_PATH=$folder${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
}

pokerlab_onnxruntime
