// Foto do recibo: reduzida no próprio celular para ~150 KB (JPEG), legível e leve para enviar.
const LIMITE_BYTES = 150 * 1024;

const bytesDe = (dataUrl) => Math.floor((dataUrl.length - dataUrl.indexOf(',') - 1) * 0.75);

function carregar(arquivo) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(arquivo);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Não consegui abrir essa imagem.')); };
    img.src = url;
  });
}

export async function reduzirFoto(arquivo) {
  const img = await carregar(arquivo);
  let lado = 1400;
  let qualidade = 0.75;
  for (let tentativa = 0; tentativa < 12; tentativa++) {
    const k = Math.min(1, lado / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', qualidade);
    if (bytesDe(url) <= LIMITE_BYTES) return url;
    if (qualidade > 0.5) qualidade -= 0.1; else lado = Math.round(lado * 0.8);
  }
  throw new Error('A foto continua grande demais mesmo reduzida.');
}
