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
- **En la última carta, si quedan dos**, piensa un par de segundos: hace la cuenta con todas las manos que puede traer el
  otro. Mientras, dice «Pensando…».
- Se guarda sola. Para acabar, cierra la ventana; al abrir te pregunta si sigues. Los nombres se quedan para la próxima.
- Con el teclado, si quieres: `ac kp` son as de corazones y rey de picas (c, p, d, t), y Enter es «Hecho».

## Las fichas de los demás

El bot solo sabe lo que apuntas. Si te retiras y la mano sigue, no ve cómo acaba: por eso te pregunta si alguien se quedó
sin fichas, y pone `~` delante de las que son «más o menos». Con fichas equivocadas, el consejo también puede fallar.
Después de una mano grande, pulsa **Contar fichas**, debajo de la mesa, y pon las de todos.

## Hablar con el bot

Pulsa **Hablar**, arriba. Sale un chat a la derecha y la mesa se sigue viendo entera. Escribe como hablas, con faltas y todo:

- «¿por qué?», «¿y si subo a 300?», «¿y si Ana me sube?», «¿y si tuviera reyes?»
- «¿cuánto tengo que poner?», «¿quién subió?», «¿qué hay en la mesa?», «¿qué me falta para la escalera?»
- «¿qué tan buena es mi mano?», «¿cómo juega Beto?», «¿cómo voy?», «¿qué pasó en la mano pasada?», «¿en qué me equivoqué?»
- «¿qué es el river?», «¿cómo deshago?»

Lo de póker lo calcula el mismo bot que da los consejos. Preguntar no mueve nada de la partida, y lo que escribes no se guarda.
Para lo demás (saludar, quejarse, platicar) hay una IA pequeña dentro de tu computadora: a veces dice cosas raras, no le
hagas caso si habla de cartas. Tarda unos segundos en despertar, se duerme sola si no la usas y se cierra con la mesa. Si
no está o no hay memoria, el chat contesta igual lo de póker. Esc cierra el chat.

## Qué esperar

- «7 de cada 10 veces» no es lo seguro que está de ganar: es cuántas veces haría eso con esa mano. Cambia a propósito,
  para que no le lean las cartas.
- **No gana siempre.** A la larga les ganó a jugadores inventados por programas. Contra personas de verdad no se ha probado.
- **Con muchas fichas** (más de 75 ciegas en juego) juega como si nadie tuviera más de 60, que es con lo que mejor juega, y
  no hace la cuenta de la última carta, que ahí le salía peor. Así un jugador fuerte le gana mucho menos, aunque a quien lo
  paga todo le saca menos de lo que podría.
- **Con ante** juega como si nadie lo hubiera puesto, porque nunca practicó con él. Así entra en más manos y sí hace la
  cuenta de la última carta. Si el ante es grande, entra en menos manos de las que debería.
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

La IA del chat tampoco va en la copia, porque pesa más de 1 GB. Sin ella, el chat contesta igual lo de póker. Para volver a
ponerla, haz una carpeta `ia` junto a **Abrir el bot** y, dentro de ella:

- en `ia\modelos`, el archivo [LFM3-1.7B-Q4_K_M.gguf](https://huggingface.co/LiquidAI/LFM3-1.7B-GGUF/resolve/main/LFM3-1.7B-Q4_K_M.gguf), de Liquid AI (1.1 GB);
- en `ia\programa`, lo que sale de [llama-b13368-bin-win-cpu-x64.zip](https://github.com/ggml-org/llama.cpp/releases/download/b13368/llama-b13368-bin-win-cpu-x64.zip), de llama.cpp (27 MB).
