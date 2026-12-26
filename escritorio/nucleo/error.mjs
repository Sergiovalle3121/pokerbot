/** Algo que no se puede hacer. `message` se le puede enseñar tal cual a quien juega; `codigo` es para el programa. */
export class ErrorDeMesa extends Error {
  constructor(codigo, texto, datos = {}) {
    super(texto);
    this.name = "ErrorDeMesa";
    this.codigo = codigo;
    this.datos = datos;
  }
}
