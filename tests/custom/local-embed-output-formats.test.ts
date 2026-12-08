import { NotImplementedError } from "../../src/local/model-registry";
import { applyOutputDtype, packSignBits, toBase64 } from "../../src/local/quantize";

// Gracefully skip the model-backed suite if node-llama-cpp is not installed
let nodeLlamaCppAvailable = false;
try {
    require.resolve("node-llama-cpp");
    nodeLlamaCppAvailable = true;
} catch {}
const describeIfNodeLlamaCpp = nodeLlamaCppAvailable ? describe : describe.skip;

describe("packSignBits", () => {
    test("packs sign bits most significant bit first", () => {
        // 1,0,1,0,0,0,0,1 -> 0b10100001 = 161
        expect(packSignBits([0.5, -0.5, 0.1, -0.1, -1, -1, -1, 0.001])).toEqual([161]);
    });

    test("zero counts as 0 (bit set only for value > 0)", () => {
        expect(packSignBits([0, 0, 0, 0, 0, 0, 0, 0])).toEqual([0]);
    });

    test("8 values per byte", () => {
        expect(packSignBits(new Array(2048).fill(1))).toHaveLength(256);
        expect(packSignBits(new Array(16).fill(1))).toEqual([255, 255]);
    });

    test("rejects a length that is not a multiple of 8", () => {
        expect(() => packSignBits([1, 2, 3])).toThrow("multiple of 8");
    });
});

describe("applyOutputDtype", () => {
    const vector = [0.5, -0.5, 0.1, -0.1, -1, -1, -1, 0.001];

    test("ubinary is the packed bytes (0..255)", () => {
        expect(applyOutputDtype(vector, "ubinary")).toEqual([161]);
    });

    test("binary is the packed bytes minus 128 (-128..127)", () => {
        expect(applyOutputDtype(vector, "binary")).toEqual([161 - 128]);
        expect(applyOutputDtype([-1, -1, -1, -1, -1, -1, -1, -1], "binary")).toEqual([-128]);
        expect(applyOutputDtype([1, 1, 1, 1, 1, 1, 1, 1], "binary")).toEqual([127]);
    });

    test("float, float32 and undefined leave the vector unchanged", () => {
        for (const dtype of ["float", "float32", undefined]) {
            expect(applyOutputDtype(vector, dtype)).toBe(vector);
        }
    });
});

describe("toBase64", () => {
    test("float is float32 little-endian", () => {
        const encoded = toBase64([1, -2.5], "float");
        expect(Buffer.from(encoded, "base64")).toEqual(Buffer.from([0, 0, 128, 63, 0, 0, 32, 192]));
    });

    test("binary is signed bytes, ubinary unsigned bytes", () => {
        expect(Array.from(Buffer.from(toBase64([-128, 127, 0], "binary"), "base64"))).toEqual([128, 127, 0]);
        expect(Array.from(Buffer.from(toBase64([0, 255, 161], "ubinary"), "base64"))).toEqual([0, 255, 161]);
    });
});

describeIfNodeLlamaCpp("voyage-4-nano output formats", () => {
    let embed: (extra: Record<string, unknown>, input?: string | string[]) => Promise<any>;

    beforeAll(async () => {
        const { VoyageAIClient } = await import("../../src/extended/ExtendedClient");
        const client = new VoyageAIClient({ apiKey: "bogus-key-not-used" });
        embed = (extra, input = ["hello world", "the quick brown fox"]) =>
            client.embed({ input, model: "voyage-4-nano", ...extra } as any);
        await embed({}, "warm-up"); // download the GGUF once, outside the per-test timeouts
    }, 600000);

    test("outputDtype 'float' (the API's name) is accepted and equals the default", async () => {
        const [plain, explicit] = [await embed({}), await embed({ outputDtype: "float" })];
        expect(explicit.data[0].embedding).toEqual(plain.data[0].embedding);
    }, 120000);

    test("ubinary is the packed sign bits of the float embedding, 8x shorter", async () => {
        const floats = await embed({});
        const packed = await embed({ outputDtype: "ubinary" });
        floats.data.forEach((item: any, k: number) => {
            expect(packed.data[k].embedding).toHaveLength(256);
            expect(packed.data[k].embedding).toEqual(packSignBits(item.embedding));
            expect(Math.min(...packed.data[k].embedding)).toBeGreaterThanOrEqual(0);
            expect(Math.max(...packed.data[k].embedding)).toBeLessThanOrEqual(255);
        });
    }, 120000);

    test("binary is ubinary minus 128", async () => {
        const [ubinary, binary] = [await embed({ outputDtype: "ubinary" }), await embed({ outputDtype: "binary" })];
        binary.data.forEach((item: any, k: number) => {
            expect(item.embedding).toEqual(ubinary.data[k].embedding.map((byte: number) => byte - 128));
        });
    }, 120000);

    test("binary works together with outputDimension", async () => {
        const result = await embed({ outputDtype: "binary", outputDimension: 512 });
        expect(result.data[0].embedding).toHaveLength(64);
    }, 120000);

    test("base64 with binary encodes the packed int8 bytes", async () => {
        const binary = await embed({ outputDtype: "binary" });
        const encoded = await embed({ outputDtype: "binary", encodingFormat: "base64" });
        const bytes = Buffer.from(encoded.data[0].embedding, "base64");
        expect(Array.from(new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length))).toEqual(
            binary.data[0].embedding,
        );
    }, 120000);

    test("int8 and uint8 are rejected instead of returning floats", async () => {
        await expect(embed({ outputDtype: "int8" })).rejects.toThrow(NotImplementedError);
        await expect(embed({ outputDtype: "uint8" })).rejects.toThrow("not supported for local models");
        // before the dimension check, like the Python SDK
        await expect(embed({ outputDtype: "int8", outputDimension: 100 })).rejects.toThrow(NotImplementedError);
    }, 120000);
});
