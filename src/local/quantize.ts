/**
 * Output formats of local embeddings that the hosted API also offers: `binary` / `ubinary`
 * (bit-packed) and `encodingFormat: "base64"`. The byte layouts match the hosted API:
 * `ubinary` is the sign bits packed most significant bit first (bit = value > 0), `binary` is the same
 * bytes minus 128 as signed integers, and base64 encodes the raw array (float32 little-endian,
 * int8 or uint8 bytes).
 */

export type LocalOutputDtype = "float" | "float32" | "binary" | "ubinary";

/** Sign bits of a float vector packed into bytes, most significant bit first (8 values per byte). */
export function packSignBits(vector: ArrayLike<number>): number[] {
    if (vector.length % 8 !== 0) {
        throw new Error(`Cannot bit-pack ${vector.length} values: the dimension must be a multiple of 8.`);
    }
    const bytes: number[] = [];
    for (let offset = 0; offset < vector.length; offset += 8) {
        let byte = 0;
        for (let bit = 0; bit < 8; bit++) {
            byte = (byte << 1) | (vector[offset + bit] > 0 ? 1 : 0);
        }
        bytes.push(byte);
    }
    return bytes;
}

/** Apply `outputDtype` to a normalized float vector. `float` / `float32` / undefined return it unchanged. */
export function applyOutputDtype(vector: number[], dtype: string | undefined): number[] {
    switch (dtype) {
        case "binary":
            return packSignBits(vector).map((byte) => byte - 128);
        case "ubinary":
            return packSignBits(vector);
        default:
            return vector;
    }
}

/** Base64 of the raw array: float32 little-endian for float output, one byte per value for int8 / uint8. */
export function toBase64(values: number[], dtype: string | undefined): string {
    const integerBytes = dtype === "binary" || dtype === "ubinary";
    const buffer = new ArrayBuffer(integerBytes ? values.length : values.length * 4);
    const view = new DataView(buffer);
    values.forEach((value, i) => {
        if (dtype === "binary") {
            view.setInt8(i, value);
        } else if (dtype === "ubinary") {
            view.setUint8(i, value);
        } else {
            view.setFloat32(i * 4, value, true);
        }
    });
    return Buffer.from(buffer).toString("base64");
}
