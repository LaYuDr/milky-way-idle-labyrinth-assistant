/* lz-string 1.5.0 decompress-only subset — Copyright (c) 2013 Pieroxy — MIT
 * 仅保留解压路径（供读取游戏 localStorage.initClientData 及兼容历史 lz-string 挑战档案）。
 * 新写入的压缩数据优先使用浏览器原生 CompressionStream("gzip")。
 */

const fromCharCode = String.fromCharCode;
const keyStrBase64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
const baseReverseDic = Object.create(null);

function getBaseValue(alphabet, character) {
  let table = baseReverseDic[alphabet];
  if (!table) {
    table = Object.create(null);
    for (let i = 0; i < alphabet.length; i += 1) {
      table[alphabet.charAt(i)] = i;
    }
    baseReverseDic[alphabet] = table;
  }
  return table[character];
}

function readBits(data, numBits, resetValue, getNextValue) {
  let bits = 0;
  let power = 1;
  const maxpower = 1 << numBits;
  while (power !== maxpower) {
    const resb = data.val & data.position;
    data.position >>= 1;
    if (data.position === 0) {
      data.position = resetValue;
      data.val = getNextValue(data.index++);
    }
    if (resb > 0) bits |= power;
    power <<= 1;
  }
  return bits;
}

function decompressCore(length, resetValue, getNextValue) {
  const dictionary = [0, 1, 2];
  let enlargeIn = 4;
  let dictSize = 4;
  let numBits = 3;
  let entry = "";
  const result = [];
  const data = { val: getNextValue(0), position: resetValue, index: 1 };

  const firstBits = readBits(data, 2, resetValue, getNextValue);
  let c;
  if (firstBits === 0) {
    c = fromCharCode(readBits(data, 8, resetValue, getNextValue));
  } else if (firstBits === 1) {
    c = fromCharCode(readBits(data, 16, resetValue, getNextValue));
  } else if (firstBits === 2) {
    return "";
  }
  dictionary[3] = c;
  let w = c;
  result.push(c);

  while (true) {
    if (data.index > length) return "";
    c = readBits(data, numBits, resetValue, getNextValue);
    if (c === 0) {
      dictionary[dictSize++] = fromCharCode(readBits(data, 8, resetValue, getNextValue));
      c = dictSize - 1;
      enlargeIn -= 1;
    } else if (c === 1) {
      dictionary[dictSize++] = fromCharCode(readBits(data, 16, resetValue, getNextValue));
      c = dictSize - 1;
      enlargeIn -= 1;
    } else if (c === 2) {
      return result.join("");
    }
    if (enlargeIn === 0) {
      enlargeIn = Math.pow(2, numBits);
      numBits += 1;
    }
    if (dictionary[c]) {
      entry = dictionary[c];
    } else if (c === dictSize) {
      entry = w + w.charAt(0);
    } else {
      return null;
    }
    result.push(entry);
    dictionary[dictSize++] = w + entry.charAt(0);
    enlargeIn -= 1;
    w = entry;
    if (enlargeIn === 0) {
      enlargeIn = Math.pow(2, numBits);
      numBits += 1;
    }
  }
}

export function decompressFromBase64(input) {
  if (input == null) return "";
  if (input === "") return null;
  return decompressCore(input.length, 32, (index) => getBaseValue(keyStrBase64, input.charAt(index)));
}

export function decompressFromUTF16(compressed) {
  if (compressed == null) return "";
  if (compressed === "") return null;
  return decompressCore(compressed.length, 16384, (index) => compressed.charCodeAt(index) - 32);
}

export function decompress(compressed) {
  if (compressed == null) return "";
  if (compressed === "") return null;
  return decompressCore(compressed.length, 32768, (index) => compressed.charCodeAt(index));
}

export async function gzipCompressString(text) {
  const raw = new TextEncoder().encode(String(text));
  if (typeof CompressionStream !== "function") {
    return { codec: "utf8-raw", bytes: raw };
  }
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream("gzip"));
  const buf = await new Response(stream).arrayBuffer();
  return { codec: "gzip-v2", bytes: new Uint8Array(buf) };
}

export async function gzipDecompressToString(bytes) {
  if (typeof DecompressionStream !== "function") {
    return new TextDecoder().decode(bytes);
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

export async function gunzipBase64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}
