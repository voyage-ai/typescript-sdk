/**
 * Model configuration and registry for local models.
 * Mirrors Python SDK's voyageai/local/model_registry.py
 */

import type * as VoyageAI from "../api/index.js";

export interface LocalModelConfig {
    /** GGUF model file on HuggingFace Hub, as a node-llama-cpp model URI */
    ggufModelUri: string;
    /** Default embedding dimension */
    defaultDimension: number;
    /** Supported Matryoshka dimensions */
    supportedDimensions: number[];
    /** Supported output precisions */
    supportedPrecisions: string[];
    /** Maximum token context length */
    maxTokens: number;
    /**
     * Instruction prompts prepended per input type. Copied from the official model's
     * config_sentence_transformers.json, which the Python SDK reads at load time;
     * the GGUF file doesn't include it.
     */
    prompts: Partial<Record<VoyageAI.EmbedRequestInputType, string>>;
}

export const SUPPORTED_MODELS: Record<string, LocalModelConfig> = {
    "voyage-4-nano": {
        // Official GGUF conversion; Q8_0 stays within 6e-4 (1 - cosine) of the original model.
        ggufModelUri: "hf:MongoDB/voyage-4-nano-GGUF/voyage-4-nano-Q8_0.gguf",
        defaultDimension: 2048,
        supportedDimensions: [2048, 1024, 512, 256],
        // int8 / uint8 are not offered: the hosted API quantizes with fixed calibration ranges that local
        // models do not have, so locally computed int8 values would not be comparable. The Python SDK
        // rejects them the same way.
        supportedPrecisions: ["float", "float32", "binary", "ubinary"],
        maxTokens: 32768,
        prompts: {
            query: "Represent the query for retrieving supporting documents: ",
            document: "Represent the document for retrieval: ",
        },
    },
};

export function isLocalModel(model: string): boolean {
    return model in SUPPORTED_MODELS;
}

export function getModelConfig(model: string): LocalModelConfig {
    const config = SUPPORTED_MODELS[model];
    if (!config) {
        throw new Error(
            `Unsupported local model '${model}'. ` +
                `Supported models: ${Object.keys(SUPPORTED_MODELS).join(", ")}`
        );
    }
    return config;
}

/** Prompt to prepend for the given input type, or "" when none applies (no inputType). */
export function getPromptForInputType(config: LocalModelConfig, inputType?: VoyageAI.EmbedRequestInputType): string {
    if (inputType == null) {
        return "";
    }
    return config.prompts[inputType] ?? "";
}

export function validateDimension(config: LocalModelConfig, dimension?: number): number {
    if (dimension == null) {
        return config.defaultDimension;
    }
    if (!config.supportedDimensions.includes(dimension)) {
        throw new Error(
            `Invalid outputDimension ${dimension}. ` +
                `Supported dimensions: ${config.supportedDimensions.join(", ")}`
        );
    }
    return dimension;
}

/** A request that is valid for the hosted API but that a local model cannot do (the Python SDK's `NotImplementedError`). */
export class NotImplementedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "NotImplementedError";
        Object.setPrototypeOf(this, NotImplementedError.prototype);
    }
}

/**
 * Reject `int8` / `uint8`: the hosted API quantizes them with fixed calibration ranges that local models
 * do not have. Same condition and message as the Python SDK (`NotImplementedError`).
 */
export function assertQuantizationSupported(precision?: string): void {
    if (precision === "int8" || precision === "uint8") {
        throw new NotImplementedError(
            `outputDtype='${precision}' is not supported for local models. ` +
                "int8/uint8 quantization requires fixed calibration ranges to match " +
                "the hosted API; use 'float'/'float32' or 'binary'/'ubinary'."
        );
    }
}

export function validatePrecision(config: LocalModelConfig, precision?: string): string | undefined {
    if (precision == null) {
        return undefined;
    }
    assertQuantizationSupported(precision);
    if (!config.supportedPrecisions.includes(precision)) {
        throw new Error(
            `Invalid outputDtype '${precision}'. ` +
                `Supported dtypes: ${config.supportedPrecisions.join(", ")}`
        );
    }
    return precision;
}

/** Validate `encodingFormat`: only `base64` (or none, for plain number arrays) exists. */
export function validateEncodingFormat(encodingFormat?: string | null): "base64" | undefined {
    if (encodingFormat == null) {
        return undefined;
    }
    if (encodingFormat !== "base64") {
        throw new Error(`Invalid encodingFormat '${encodingFormat}'. Supported: base64 (or omit it).`);
    }
    return encodingFormat;
}
