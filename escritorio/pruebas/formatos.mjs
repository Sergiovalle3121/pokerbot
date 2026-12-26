// Otras mesas para probar: cuántas fichas, qué ciegas y cada cuántas manos suben, el ante y los premios.
const DEL_BOT = [[10, 20], [15, 30], [25, 50], [40, 80], [60, 120], [100, 200], [150, 300], [250, 500], [400, 800], [600, 1200]];
const NUNCA = 1000000;
export const FORMATOS = {
  // Sin torneo: un solo premio y las ciegas no suben.
  "sin torneo, 100 ciegas": { fichas: 2000, manos: NUNCA, niveles: [[10, 20], [10, 20]], premios: [600] },
  "sin torneo, 300 ciegas, 3/5": { fichas: 1500, manos: NUNCA, niveles: [[3, 5], [3, 5]], premios: [600] },
  "sin torneo, 40 ciegas, con ante": { fichas: 2000, manos: NUNCA, niveles: [[25, 50], [25, 50]], premios: [600], ante: 5 },
  "el ganador se lleva todo": { fichas: 1500, manos: 8, niveles: DEL_BOT, premios: [1000] },
  "tres premios": { fichas: 3000, manos: 15, niveles: DEL_BOT, premios: [300, 180, 120] },
  "cuatro premios": { fichas: 1000, manos: 10, niveles: DEL_BOT, premios: [40, 30, 20, 10] },
  "cinco premios, rápido": { fichas: 500, manos: 5, niveles: DEL_BOT, premios: [250, 150, 100, 60, 40] },
  "seis premios": { fichas: 1500, manos: 6, niveles: DEL_BOT, premios: [10, 8, 6, 4, 2, 1] },
  "dos premios con ante": { fichas: 5000, manos: 9, niveles: [[50, 100], [75, 150], [100, 200], [200, 400], [300, 600], [500, 1000]], premios: [70, 30], ante: 10 },
  "muchas fichas": { fichas: 20000, manos: 20, niveles: DEL_BOT, premios: [650, 350] },
};

/** La mesa del programa que corresponde a ese torneo. */
export const configDe = ({ manos, niveles, premios, ante = 0 }) => ({
  premios: premios.length === 1 && manos === NUNCA ? null : premios, ante,
  ...(manos === NUNCA ? { niveles: "nunca", ciegas: niveles[0] } : { niveles: { manos, lista: niveles } }),
});
