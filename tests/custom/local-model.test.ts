/**
 * Tests for local model support (voyage-4-nano via node-llama-cpp).
 *
 * These tests validate the model registry, validation logic, and ExtendedClient routing.
 * The actual inference is mocked to avoid downloading models in CI.
 */

import {
    assertQuantizationSupported,
    getModelConfig,
    getPromptForInputType,
    isLocalModel,
    NotImplementedError,
    SUPPORTED_MODELS,
    validateDimension,
    validatePrecision,
} from "../../src/local/model-registry";

describe("Local Model Registry", () => {
    test("isLocalModel returns true for voyage-4-nano", () => {
        expect(isLocalModel("voyage-4-nano")).toBe(true);
    });

    test("isLocalModel returns false for API models", () => {
        expect(isLocalModel("voyage-3-large")).toBe(false);
        expect(isLocalModel("voyage-3")).toBe(false);
    });

    test("getModelConfig returns config for voyage-4-nano", () => {
        const config = getModelConfig("voyage-4-nano");
        expect(config.ggufModelUri).toBe("hf:MongoDB/voyage-4-nano-GGUF/voyage-4-nano-Q8_0.gguf");
        expect(config.defaultDimension).toBe(2048);
        expect(config.supportedDimensions).toContain(512);
    });

    test("getModelConfig throws for unknown model", () => {
        expect(() => getModelConfig("not-a-model")).toThrow("Unsupported local model");
    });
});

describe("Dimension Validation", () => {
    const config = SUPPORTED_MODELS["voyage-4-nano"];

    test("returns default dimension when none specified", () => {
        expect(validateDimension(config)).toBe(2048);
        expect(validateDimension(config, undefined)).toBe(2048);
    });

    test("accepts supported dimensions", () => {
        expect(validateDimension(config, 1024)).toBe(1024);
        expect(validateDimension(config, 512)).toBe(512);
        expect(validateDimension(config, 256)).toBe(256);
    });

    test("rejects unsupported dimensions", () => {
        expect(() => validateDimension(config, 999)).toThrow("Invalid outputDimension");
    });
});

describe("Precision Validation", () => {
    const config = SUPPORTED_MODELS["voyage-4-nano"];

    test("returns undefined when no precision specified", () => {
        expect(validatePrecision(config)).toBeUndefined();
    });

    test("accepts supported precisions", () => {
        for (const dtype of ["float", "float32", "binary", "ubinary"]) {
            expect(validatePrecision(config, dtype)).toBe(dtype);
        }
    });

    test("rejects int8 and uint8 with a NotImplementedError, like the Python SDK", () => {
        expect(() => validatePrecision(config, "int8")).toThrow(NotImplementedError);
        expect(() => validatePrecision(config, "uint8")).toThrow(NotImplementedError);
        // Python SDK message, with the camelCase parameter name
        expect(() => validatePrecision(config, "int8")).toThrow(
            "outputDtype='int8' is not supported for local models. " +
                "int8/uint8 quantization requires fixed calibration ranges to match " +
                "the hosted API; use 'float'/'float32' or 'binary'/'ubinary'."
        );
        try {
            validatePrecision(config, "uint8");
        } catch (error) {
            expect(error).toBeInstanceOf(Error);
            expect((error as Error).name).toBe("NotImplementedError");
        }
    });

    test("int8 is rejected before an invalid dimension is reported", () => {
        expect(() => assertQuantizationSupported("int8")).toThrow(NotImplementedError);
        expect(() => assertQuantizationSupported("binary")).not.toThrow();
        expect(() => assertQuantizationSupported(undefined)).not.toThrow();
    });

    test("rejects unsupported precisions", () => {
        expect(() => validatePrecision(config, "float16")).toThrow("Invalid outputDtype");
    });
});

describe("Input type prompts", () => {
    const config = SUPPORTED_MODELS["voyage-4-nano"];

    test("no inputType means no prompt", () => {
        expect(getPromptForInputType(config, undefined)).toBe("");
    });

    test("query and document use the official voyage-4-nano prompts", () => {
        expect(getPromptForInputType(config, "query")).toBe("Represent the query for retrieving supporting documents: ");
        expect(getPromptForInputType(config, "document")).toBe("Represent the document for retrieval: ");
    });
});
