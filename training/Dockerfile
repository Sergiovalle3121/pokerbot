FROM rust:1.85-bookworm AS rust-builder
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
RUN cargo build --locked --release -p poker-engine --bin poker_training_driver

FROM python:3.12-slim-bookworm AS runtime
ARG TORCH_VERSION=2.5.1
ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cu124
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    POKERLAB_ENGINE_DRIVER=/usr/local/bin/poker_training_driver \
    POKERLAB_WORKSPACE_ROOT=/opt/pokerlab \
    POKERLAB_DEVICE=cuda
RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates libgomp1 \
    && rm -rf /var/lib/apt/lists/*
RUN python -m pip install --no-cache-dir "numpy>=1.26,<3" \
    && python -m pip install --no-cache-dir --index-url "${TORCH_INDEX_URL}" "torch==${TORCH_VERSION}"
COPY --from=rust-builder /src/target/release/poker_training_driver /usr/local/bin/poker_training_driver
COPY training /opt/pokerlab/training
RUN python -m pip install --no-cache-dir --no-deps /opt/pokerlab/training
WORKDIR /opt/pokerlab
CMD ["pokerlab-train", "--help"]
