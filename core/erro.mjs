// Erro de negócio: a mensagem (em português) é mostrada ao usuário e o status vira o código HTTP.
export class ErroNegocio extends Error {
  constructor(msg, status = 400, dados = null) { super(msg); this.status = status; this.dados = dados; }
}
