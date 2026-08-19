# poker-eval

Componentes independientes del motor para PokerLab SNG6:

- métricas de torneo y bootstrap percentil reproducible con ChaCha8;
- bootstrap multinomial exacto por categorías para escalar los premios discretos de 100k+ muestras;
- rotación cíclica de todos los agentes por todos los asientos;
- reglas auditables para etiquetar un modelo como `strong` o `experimental`;
- replay JSON versionado con huella SHA-256;
- SQLite versionado para agentes, torneos, manos, acciones y evaluaciones.

El crate no conoce cartas, reglas ni observaciones internas del motor. Los
campos extensibles son JSON y los tipos públicos usan `serde` para mantener la
integración desacoplada.

```powershell
cargo test --manifest-path crates/poker-eval/Cargo.toml
```

La especificación de integración está en `docs/evaluation-storage-api.md`, el
formato de replay en `docs/replay-format.md` y el límite de seguridad en
`docs/offline-threat-boundary.md`.

El contrato batch congelado, su precommit SHA-256 y el gate estructural
fail-closed están en `batch.rs`. El ejecutable offline que juega, checkpointa y
reanuda el protocolo está en `crates/poker-batch-eval`; no usa la ruta corta de
evaluación de la UI.
