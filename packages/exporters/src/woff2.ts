/**
 * Package HarfBuzz's subset as WOFF2 with untransformed tables and literal
 * Brotli blocks. The subset is already small. Literal blocks keep the
 * encoder independent of optional browser compression APIs.
 *
 * https://www.w3.org/TR/WOFF2/#table_dir_format
 * https://www.rfc-editor.org/rfc/rfc7932.html#section-9
 */
export function encodeWoff2(font: Uint8Array): Uint8Array {
  const sfnt = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const tableCount = sfnt.getUint16(4);
  const directory: number[] = [];
  const data = new Uint8Array(font.length);
  let dataLength = 0;
  let sfntLength = 12 + tableCount * 16;
  for (let index = 0; index < tableCount; index += 1) {
    const record = 12 + index * 16;
    const tag = sfnt.getUint32(record);
    const offset = sfnt.getUint32(record + 8);
    const length = sfnt.getUint32(record + 12);
    const isOutline = tag === 0x676c7966 || tag === 0x6c6f6361; // glyf or loca
    // Index 63 stores the explicit tag. glyf and loca use transform 3
    // for untransformed data and all other tables use transform 0.
    directory.push(
      isOutline ? 0xff : 0x3f,
      ...font.subarray(record, record + 4),
    );
    const base128 = [length & 0x7f];
    for (let rest = length >>> 7; rest; rest >>>= 7)
      base128.unshift((rest & 0x7f) | 0x80);
    directory.push(...base128);
    data.set(font.subarray(offset, offset + length), dataLength);
    dataLength += length;
    sfntLength += Math.ceil(length / 4) * 4;
  }

  const blockSize = 0x10000;
  const headerSize = 48;
  const streamLength = dataLength + Math.ceil(dataLength / blockSize) * 3 + 1;
  // Chrome's WOFF2 decoder rounds the end of the stream to a four-byte
  // boundary, even when the optional metadata and private blocks are absent.
  const fileLength = headerSize + directory.length + streamLength;
  const output = new Uint8Array(Math.ceil(fileLength / 4) * 4);
  const header = new DataView(output.buffer);
  header.setUint32(0, 0x774f4632); // wOF2
  header.setUint32(4, sfnt.getUint32(0));
  header.setUint32(8, output.length);
  header.setUint16(12, tableCount);
  header.setUint32(16, sfntLength);
  header.setUint32(20, streamLength);
  output.set(directory, headerSize);

  let cursor = headerSize + directory.length;
  for (let offset = 0; offset < dataLength; offset += blockSize) {
    const length = Math.min(blockSize, dataLength - offset);
    // First block: WBITS=16 (one zero bit). Each block: ISLAST=0,
    // MNIBBLES=4 (two zero bits), MLEN-1, ISUNCOMPRESSED=1.
    const lengthBit = offset === 0 ? 4 : 3;
    const block = (length - 1 + blockSize) << lengthBit;
    output[cursor++] = block & 0xff;
    output[cursor++] = (block >>> 8) & 0xff;
    output[cursor++] = block >>> 16;
    output.set(data.subarray(offset, offset + length), cursor);
    cursor += length;
  }
  output[cursor] = 0x03; // ISLAST and ISLASTEMPTY
  return output;
}
