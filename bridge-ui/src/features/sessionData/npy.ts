/** numpy's `.npy` format, read: what `data_recorder` writes for a tensor.
 * https://numpy.org/doc/stable/reference/generated/numpy.lib.format.html */

/** An array: its values in row-major (C) order, as numbers. */
export interface NdArray {
  shape: number[];
  /** numpy's element type name (`float32`, `int64`, `bool`, ...). */
  dtype: string;
  values: Float64Array;
}

const MAGIC = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]; // \x93NUMPY

interface ElementType {
  name: string;
  size: number;
  read: (view: DataView, offset: number) => number;
}

function float16(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x3ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 0x1f) return fraction ? NaN : sign * Infinity;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

/** Little-endian (and byte-sized) element types, by their `descr` without the order mark. */
const TYPES: Record<string, ElementType> = {
  b1: { name: "bool", size: 1, read: (view, at) => view.getUint8(at) },
  i1: { name: "int8", size: 1, read: (view, at) => view.getInt8(at) },
  u1: { name: "uint8", size: 1, read: (view, at) => view.getUint8(at) },
  i2: { name: "int16", size: 2, read: (view, at) => view.getInt16(at, true) },
  u2: { name: "uint16", size: 2, read: (view, at) => view.getUint16(at, true) },
  i4: { name: "int32", size: 4, read: (view, at) => view.getInt32(at, true) },
  u4: { name: "uint32", size: 4, read: (view, at) => view.getUint32(at, true) },
  i8: { name: "int64", size: 8, read: (view, at) => Number(view.getBigInt64(at, true)) },
  u8: { name: "uint64", size: 8, read: (view, at) => Number(view.getBigUint64(at, true)) },
  f2: { name: "float16", size: 2, read: (view, at) => float16(view.getUint16(at, true)) },
  f4: { name: "float32", size: 4, read: (view, at) => view.getFloat32(at, true) },
  f8: { name: "float64", size: 8, read: (view, at) => view.getFloat64(at, true) },
};

/** The header's dictionary, a Python literal: `{'descr': '<f4', 'fortran_order': False, 'shape': (2, 3), }`. */
function header(text: string): { descr: string; fortran: boolean; shape: number[] } {
  const descr = /'descr':\s*'([^']*)'/.exec(text)?.[1];
  const fortran = /'fortran_order':\s*(True|False)/.exec(text)?.[1];
  const shape = /'shape':\s*\(([^)]*)\)/.exec(text)?.[1];
  if (descr === undefined || fortran === undefined || shape === undefined) {
    throw new Error(`not an .npy header: ${text.trim()}`);
  }
  return {
    descr,
    fortran: fortran === "True",
    shape: shape.split(",").map((part) => part.trim()).filter(Boolean).map(Number),
  };
}

/** The array an `.npy` file holds; an error naming what is not read
 * (big-endian, structured or object arrays). */
export function readNpy(buffer: ArrayBuffer): NdArray {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 10 || MAGIC.some((byte, index) => bytes[index] !== byte)) throw new Error("not an .npy file");
  const view = new DataView(buffer);
  const major = bytes[6];
  const headerLength = major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
  const start = major === 1 ? 10 : 12;
  const { descr, fortran, shape } = header(new TextDecoder(major === 3 ? "utf-8" : "latin1").decode(bytes.subarray(start, start + headerLength)));
  const order = descr[0];
  const type = TYPES[descr.slice(1)];
  if (type === undefined || order === ">" || (order === "|" && type.size > 1)) {
    throw new Error(`an .npy array of ${descr} is not read here (little-endian numbers and booleans are)`);
  }
  const count = shape.reduce((product, size) => product * size, 1);
  const offset = start + headerLength;
  if (offset + count * type.size > bytes.length) throw new Error(`the .npy file is cut: ${count} values of ${type.name} do not fit`);
  const stored = new Float64Array(count);
  for (let index = 0; index < count; index += 1) stored[index] = type.read(view, offset + index * type.size);
  return { shape, dtype: type.name, values: fortran ? toRowMajor(stored, shape) : stored };
}

/** Column-major values in row-major order. */
function toRowMajor(values: Float64Array, shape: number[]): Float64Array {
  const result = new Float64Array(values.length);
  const rank = shape.length;
  const index = new Array<number>(rank).fill(0);
  for (let position = 0; position < values.length; position += 1) {
    // `position` walks the column-major order: the first index changes fastest.
    let rowMajor = 0;
    shape.forEach((length, axis) => { rowMajor = rowMajor * length + (index[axis] ?? 0); });
    result[rowMajor] = values[position] ?? NaN;
    for (let axis = 0; axis < rank; axis += 1) {
      const next = (index[axis] ?? 0) + 1;
      if (next < (shape[axis] ?? 0)) {
        index[axis] = next;
        break;
      }
      index[axis] = 0;
    }
  }
  return result;
}
