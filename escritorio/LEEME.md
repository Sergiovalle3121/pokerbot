# Bot de póker

Una mesa dibujada en tu computadora: tocas lo que va pasando y te dice qué jugar.

## Cómo se usa

1. Doble clic en **Abrir el bot**. Sale la mesa. Pulsa **Empezar**.
2. Toca tus dos cartas.
3. Contesta la pregunta grande de la derecha: qué hizo cada uno. **Se retiran todos hasta mí** ahorra clics.
4. Cuando te toca, sale en grande qué hacer. Hazlo en la mesa y pulsa **Hecho**.
5. Al final, toca a quien ganó. La mano siguiente empieza sola.

- **Deshacer** quita lo último, tantas veces como quieras.
- **Toca a alguien en la mesa** para cambiar su nombre o sus fichas, o decir que se levantó, se fue o compró más.
- **Ciegas**, arriba, es para cuando suben.
- Se guarda sola. Para acabar, cierra la ventana; al abrir te pregunta si sigues. Los nombres se quedan para la próxima.
- Con el teclado, si quieres: `ac kp` son as de corazones y rey de picas (c, p, d, t), y Enter es «Hecho».

## Las fichas de los demás

El bot solo sabe lo que apuntas. Si te retiras y la mano sigue, no ve cómo acaba: por eso te pregunta si alguien se quedó
sin fichas, y pone `~` delante de las que son «más o menos». Con fichas equivocadas, el consejo también puede fallar.
Después de una mano grande, pulsa **Contar fichas**, debajo de la mesa, y pon las de todos.

## Qué esperar

- «7 de cada 10 veces» no es lo seguro que está de ganar: es cuántas veces haría eso con esa mano. Cambia a propósito,
  para que no le lean las cartas.
- **No gana siempre.** A la larga les ganó a jugadores inventados por programas. Contra personas de verdad no se ha probado.
- **Un experto le puede ganar**, sobre todo cuando quedan dos. Donde mejor juega: torneos de 4 a 6, con 1,500 fichas y
  ciegas 10/20.

## Para quién no es

Es para jugar entre amigos que saben que lo usas, y sin dinero. No es para salas de internet ni para aplicaciones de
otros: ahí es hacer trampa. No mira tu pantalla ni hace clics; solo sabe lo que tú le dices.

El bot no usa internet. La ventana es de Edge, el navegador de Windows, y Edge puede hablar con Microsoft por su cuenta;
el bot no le da nada de tu partida y le pide que no salga.

## Si se borra de tu computadora

Hay una copia en tu GitHub: botón verde **Code**, **Download ZIP**, saca la carpeta entera del zip, entra en
`escritorio` y doble clic en **Abrir el bot**. Tus partidas no están ahí: se guardan solo en tu computadora.

Hace falta Node 18 o más nuevo (gratis, en nodejs.org) y Edge, que viene con Windows.
