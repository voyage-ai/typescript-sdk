/**
 * Extended VoyageAI client with local model support, client-side chunking, client metadata headers
 * and cloud provider routing
 */

import type * as VoyageAI from "../api/index.js";
import { BearerAuthProvider } from "../auth/BearerAuthProvider.js";
import { VoyageAIClient as GeneratedClient } from "../Client.js";
import { environmentProvider } from "../cloud/env-provider.js";
import { isProviderResolutionError, type Provider, type Transport } from "../cloud/providers.js";
import { createTransportFetch } from "../cloud/transport-fetch.js";
import { HttpResponsePromise } from "../core/fetcher/HttpResponsePromise.js";
import { abortRawResponse, unknownRawResponse } from "../core/fetcher/RawResponse.js";
import { Supplier } from "../core/fetcher/Supplier.js";
import { mergeHeaders } from "../core/headers.js";
import { VoyageAIError, VoyageAITimeoutError } from "../errors/index.js";
import { isLocalModel, localEmbed } from "../local/index.js";
import type { TokenizeResult } from "../local/tokenizer.js";
import { tokenizeTexts } from "../local/tokenizer.js";
import { withDefaultBaseUrl } from "./base-url.js";
import {
    buildMetadataHeaders,
    type ClientMetadataEntry,
    formatWrapperHeader,
    validateClientMetadataEntry,
    withModelHeader,
} from "./client-metadata.js";

export type ChunkFn = (text: string) => string[];

export interface ContextualizedEmbedOptions extends VoyageAI.ContextualizedEmbedRequest {
    chunkFn?: ChunkFn;
}

export interface ContextualizedEmbeddingsResultItem {
    index: number;
    embeddings: number[][];
    chunkTexts?: string[];
}

export interface ContextualizedEmbedResult {
    results: ContextualizedEmbeddingsResultItem[];
    totalTokens: number;
    chunkTexts?: string[][];
    chunkerVersion?: string;
    rawResponse: VoyageAI.ContextualizedEmbedResponse;
}

/**
 * What `contextualizedEmbed()` resolves to: the wrapped result (`results`, `totalTokens`, ...)
 * plus every field of the generated API response (`data`, `usage`, `model`, ...).
 * Being a superset of `VoyageAI.ContextualizedEmbedResponse` keeps the override assignable to the
 * generated client's method, which the emitted `.d.ts` needs to typecheck with `skipLibCheck: false`.
 */
export type ContextualizedEmbedResponseWithResult = ContextualizedEmbedResult & VoyageAI.ContextualizedEmbedResponse;

/** Options of {@link VoyageAIClient}: the generated client's options plus an optional provider. */
export type VoyageAIClientOptions = GeneratedClient.Options & {
    /**
     * Backend to route `embed`, `rerank`, `multimodalEmbed` and `contextualizedEmbed` to, e.g.
     * `sagemakerProvider({ region })`. Models the provider declines go to the Voyage API. `fetch`,
     * `headers`, `timeoutInSeconds`, `maxRetries` and `logging` apply to provider calls too.
     *
     * When omitted, the `VOYAGE_CLOUD_PROVIDER` environment variable decides (`aws`: SageMaker,
     * configured from the standard AWS environment); unset, every call goes to the Voyage API. That
     * is how clients created inside integrations (LangChain, LlamaIndex, ...) reach a cloud provider
     * unchanged. A provider chosen by the environment never falls back to the Voyage API: a model it
     * cannot serve fails with its `ProviderResolutionError`, even when a Voyage API key is set.
     */
    provider?: Provider;
};

/**
 * Stands in for the Voyage API key on provider calls, so the generated bearer auth never fails
 * for a client that has only cloud credentials. The resulting `Authorization` header is dropped
 * before the request reaches the provider, which signs the request itself.
 */
const PROVIDER_CALL_API_KEY = "voyageai-provider-call";

export class VoyageAIClient extends GeneratedClient {
    private readonly _wrappers: ClientMetadataEntry[] = [];
    private readonly _provider: Provider | undefined;
    /** True when `_provider` came from `VOYAGE_CLOUD_PROVIDER`: such a provider never falls back to the API. */
    private readonly _providerFromEnvironment: boolean;
    /** Models already warned about after a provider resolution failure (at most once per model). */
    private readonly _warnedModels: Set<string> = new Set();

    constructor(options: VoyageAIClientOptions = {}) {
        const { provider, ...clientOptions } = options;
        const metadataHeaders = buildMetadataHeaders();
        super({
            ...clientOptions,
            headers: mergeHeaders(metadataHeaders, clientOptions.headers) as GeneratedClient.Options["headers"],
        });
        this._provider = provider ?? environmentProvider();
        this._providerFromEnvironment = provider === undefined && this._provider !== undefined;
    }

    /** The provider this client routes calls to, or `undefined` when every call goes to the Voyage API. */
    public get provider(): Provider | undefined {
        return this._provider;
    }

    /**
     * Voyage embedding endpoint receives as input a string (or a list of strings) and other arguments such as the preferred model name, and returns a response containing a list of embeddings.
     *
     * For local models (e.g., 'voyage-4-nano'), embeddings are computed locally using Transformers.js.
     * Locally, `outputDtype` supports `float`, `binary` and `ubinary` (bit-packed like the API) and
     * `encodingFormat: "base64"` is honored; `int8` and `uint8` are rejected (they need the API's fixed
     * calibration ranges).
     * For all other models, the request is forwarded to the configured provider, or the Voyage AI API.
     *
     * @param {VoyageAI.EmbedRequest} request
     * @param {GeneratedClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @example
     *     // Local embedding (no API key required)
     *     await client.embed({
     *         input: "hello world",
     *         model: "voyage-4-nano"
     *     })
     *
     * @example
     *     // API embedding
     *     await client.embed({
     *         input: "hello world",
     *         model: "voyage-3-large"
     *     })
     */
    public embed(
        request: VoyageAI.EmbedRequest,
        requestOptions?: GeneratedClient.RequestOptions,
    ): HttpResponsePromise<VoyageAI.EmbedResponse> {
        if (isLocalModel(request.model)) {
            return HttpResponsePromise.fromPromise(
                localEmbed(request).then((data) => ({ data, rawResponse: unknownRawResponse })),
            );
        }
        return this.send(request.model, requestOptions, (client, options) => client.embed(request, options));
    }

    /**
     * Voyage reranker endpoint receives as input a query, a list of documents, and other arguments such as the model name, and returns a response containing the reranking results.
     * The model is also sent as the `X-Voyage-Model` header.
     */
    public rerank(
        request: VoyageAI.RerankRequest,
        requestOptions?: GeneratedClient.RequestOptions,
    ): HttpResponsePromise<VoyageAI.RerankResponse> {
        return this.send(request.model, requestOptions, (client, options) => client.rerank(request, options));
    }

    /**
     * Voyage multimodal embedding endpoint. The model is also sent as the `X-Voyage-Model` header.
     */
    public multimodalEmbed(
        request: VoyageAI.MultimodalEmbedRequest,
        requestOptions?: GeneratedClient.RequestOptions,
    ): HttpResponsePromise<VoyageAI.MultimodalEmbedResponse> {
        return this.send(request.model, requestOptions, (client, options) => client.multimodalEmbed(request, options));
    }

    /**
     * Contextualized embeddings with client-side chunking and server-side auto-chunking support.
     *
     * Returns a `ContextualizedEmbedResult` wrapping the API response with extracted
     * embeddings, chunk texts, and token counts — mirroring the Python SDK's
     * `ContextualizedEmbeddingsObject`.
     *
     * @param request - Embed request with optional `chunkFn` for client-side chunking.
     * @param requestOptions - Request-specific configuration.
     */
    public contextualizedEmbed(
        request: ContextualizedEmbedOptions,
        requestOptions?: GeneratedClient.RequestOptions,
    ): HttpResponsePromise<ContextualizedEmbedResponseWithResult> {
        return rejectOnThrow(() => {
            const { chunkFn, ...apiRequest } = request;
            const normalizedRequest = validateAndNormalizeContextualizedInputs(apiRequest, chunkFn);

            const requestInputs = chunkFn
                ? applyChunking(normalizedRequest.inputs as string[][], chunkFn)
                : normalizedRequest.inputs;

            const clientChunkTexts = chunkFn ? (requestInputs as string[][]) : undefined;
            const apiBody = { ...normalizedRequest, inputs: requestInputs };

            return HttpResponsePromise.fromPromise(
                this.send(normalizedRequest.model, requestOptions, (client, options) =>
                    client.contextualizedEmbed(apiBody, options),
                )
                    .withRawResponse()
                    .then(({ data, rawResponse }) => ({
                        data: { ...data, ...buildContextualizedResult(data, clientChunkTexts) },
                        rawResponse,
                    })),
            );
        });
    }

    /**
     * Tokenize texts using the specified model's tokenizer.
     * Works with both local models (e.g., 'voyage-4-nano') and API models (e.g., 'voyage-3-large').
     *
     * @param texts - Array of strings to tokenize
     * @param model - Voyage model name
     * @returns Array of TokenizeResult, each containing tokens (string[]) and ids (number[])
     *
     * @example
     *     const results = await client.tokenize(["hello world"], "voyage-4-nano");
     *     console.log(results[0].tokens); // ["hello", "world"]
     *     console.log(results[0].ids);    // [123, 456]
     */
    public async tokenize(texts: string[], model: string): Promise<TokenizeResult[]> {
        return tokenizeTexts(model, texts);
    }

    /**
     * Register a wrapper library's metadata so it is included in subsequent
     * requests via the `X-Voyage-Wrapper` header. Name and version are trimmed;
     * duplicate entries (same trimmed name + version) are silently ignored.
     *
     * @param entry - The wrapper name and version to register.
     * @throws Error if the name or version is not a string, is empty after trimming,
     *     contains anything but printable ASCII, or contains the reserved `|` / `/` delimiters.
     *
     * @example
     *     client.appendClientMetadata({ name: "mem0", version: "1.2.3" });
     */
    public appendClientMetadata(rawEntry: ClientMetadataEntry): void {
        const entry = validateClientMetadataEntry(rawEntry);
        const exists = this._wrappers.some((w) => w.name === entry.name && w.version === entry.version);
        if (!exists) {
            this._wrappers.push(entry);
            const wrapperValue = formatWrapperHeader(this._wrappers);
            if (wrapperValue != null) {
                (this._options as any).headers = mergeHeaders((this._options as any).headers, {
                    "X-Voyage-Wrapper": wrapperValue,
                });
            }
        }
    }

    /**
     * Resolve the destination before handing the request to the generated client. Provider
     * discovery consumes the same timeout budget as the first HTTP attempt.
     */
    private send<T>(
        model: string,
        requestOptions: GeneratedClient.RequestOptions | undefined,
        call: (client: GeneratedClient, options: GeneratedClient.RequestOptions) => HttpResponsePromise<T>,
    ): HttpResponsePromise<T> {
        return HttpResponsePromise.fromPromise(
            (async () => {
                const options = withModelHeader(model, requestOptions);
                const provider = this._provider;
                if (provider === undefined) {
                    return call(this.voyageApiClient(await this.apiKey()), options).withRawResponse();
                }
                const timeout = options.timeoutInSeconds ?? this._options.timeoutInSeconds ?? 60;
                const start = performance.now();
                const destination = await waitForProvider(
                    () => this.resolveDestination(provider, model),
                    options.abortSignal,
                    timeout * 1000,
                );
                checkAborted(options.abortSignal);
                const remainingSeconds = timeout - (performance.now() - start) / 1000;
                if (remainingSeconds <= 0) {
                    throw discoveryTimeoutError();
                }
                if (destination.warning !== undefined) {
                    this.warnFallbackOnce(model, provider.name, destination.warning);
                }
                return call(destination.client, { ...options, timeoutInSeconds: remainingSeconds }).withRawResponse();
            })(),
        );
    }

    private voyageApiClient(apiKey: string | undefined): GeneratedClient {
        if (apiKey === undefined) {
            throw new VoyageAIError({ message: BearerAuthProvider.AUTH_CONFIG_ERROR_MESSAGE });
        }
        // The same key selects the base URL and authenticates the request, even for rotating suppliers.
        const { authProvider: _auth, ...options } = this._options;
        return new GeneratedClient(withDefaultBaseUrl({ ...options, apiKey }));
    }

    /**
     * Ask the provider for a transport. A {@link ProviderResolutionError} from a provider passed in
     * code falls back to the Voyage API (warned once per model) when a Voyage API key is configured,
     * and propagates otherwise — the fallback would fail anyway, and the resolution error explains
     * what went wrong. From a provider chosen by `VOYAGE_CLOUD_PROVIDER` it always propagates: the
     * environment asked for that cloud, and the input must not leave it for the hosted API.
     */
    private async resolveDestination(
        provider: Provider,
        model: string,
    ): Promise<{ client: GeneratedClient; warning?: string }> {
        let transport: Transport | undefined;
        try {
            transport = await provider.resolve(model);
        } catch (error) {
            if (isProviderResolutionError(error) && !this._providerFromEnvironment) {
                const apiKey = await this.apiKey();
                if (apiKey !== undefined) {
                    return { client: this.voyageApiClient(apiKey), warning: error.message };
                }
            }
            throw error;
        }
        return { client: transport ? this.providerClient(transport) : this.voyageApiClient(await this.apiKey()) };
    }

    /**
     * A generated client whose requests go to `transport` instead of the Voyage API. It shares
     * this client's headers (SDK identity, wrapper metadata), retry, timeout and logging settings,
     * and runs the transport as its `fetch`.
     */
    private providerClient(transport: Transport): GeneratedClient {
        return new GeneratedClient({
            baseUrl: transport.baseUrl,
            apiKey: PROVIDER_CALL_API_KEY,
            headers: this._options.headers,
            timeoutInSeconds: this._options.timeoutInSeconds,
            maxRetries: this._options.maxRetries,
            logging: this._options.logging,
            fetch: createTransportFetch(transport, this._options.fetch),
        });
    }

    private async apiKey(): Promise<string | undefined> {
        const supplied = await Supplier.get(this._options.apiKey);
        const env = typeof process !== "undefined" ? process.env?.VOYAGE_API_KEY : undefined;
        return supplied || env || undefined;
    }

    /** Emit the fallback warning at most once per model (same wording as the Python SDK). */
    private warnFallbackOnce(model: string, providerName: string, reason: string): void {
        if (this._warnedModels.has(model)) {
            return;
        }
        this._warnedModels.add(model);
        const message = `Model '${model}' could not be routed to provider '${providerName}' (${reason}); falling back to the Voyage API.`;
        if (typeof process !== "undefined" && typeof process.emitWarning === "function") {
            process.emitWarning(message);
        } else {
            console.warn(message);
        }
    }
}

function discoveryTimeoutError(): VoyageAITimeoutError {
    return new VoyageAITimeoutError("Timeout exceeded while resolving the cloud provider.");
}

function providerAbortError(): VoyageAIError {
    return new VoyageAIError({ message: "The user aborted a request", rawResponse: abortRawResponse });
}

function checkAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted) {
        throw providerAbortError();
    }
}

/** Stop waiting for the current caller while allowing shared discovery to serve other callers. */
async function waitForProvider<T>(
    run: () => Promise<T>,
    signal: AbortSignal | undefined,
    timeoutMs: number,
): Promise<T> {
    checkAborted(signal);
    if (timeoutMs <= 0) {
        throw discoveryTimeoutError();
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
        const interrupted = new Promise<never>((_, reject) => {
            onAbort = () => reject(providerAbortError());
            signal?.addEventListener("abort", onAbort, { once: true });
            if (Number.isFinite(timeoutMs)) {
                timer = setTimeout(() => reject(discoveryTimeoutError()), timeoutMs);
            }
        });
        return await Promise.race([interrupted, run()]);
    } finally {
        clearTimeout(timer);
        if (onAbort !== undefined) {
            signal?.removeEventListener("abort", onAbort);
        }
    }
}

/** Turn a synchronous validation error into a rejected promise, so callers see one failure mode. */
function rejectOnThrow<T>(call: () => HttpResponsePromise<T>): HttpResponsePromise<T> {
    try {
        return call();
    } catch (error) {
        return HttpResponsePromise.fromPromise<T>(Promise.reject(error));
    }
}

export function buildContextualizedResult(
    response: VoyageAI.ContextualizedEmbedResponse,
    clientChunkTexts?: string[][],
): ContextualizedEmbedResult {
    const results: ContextualizedEmbeddingsResultItem[] = [];
    const serverTextsPerDoc: (string[] | undefined)[] = [];

    for (let i = 0; i < (response.data ?? []).length; i++) {
        const doc = response.data![i];
        const embeddings = (doc.data ?? []).map((chunk) => chunk.embedding ?? []);

        let chunkTexts: string[] | undefined;

        if (clientChunkTexts !== undefined) {
            chunkTexts = clientChunkTexts[i];
        } else {
            const perDocTexts = (doc.data ?? []).map((chunk) => chunk.text);
            if (perDocTexts.every((t) => t !== undefined)) {
                serverTextsPerDoc.push(perDocTexts as string[]);
                chunkTexts = perDocTexts as string[];
            } else if (perDocTexts.some((t) => t !== undefined)) {
                throw new Error(
                    `inputs[${i}] returned a partial set of chunk texts; expected text on every chunk or none`,
                );
            } else {
                serverTextsPerDoc.push(undefined);
                chunkTexts = undefined;
            }
        }

        results.push({ index: i, embeddings, chunkTexts });
    }

    let resultChunkTexts: string[][] | undefined;

    if (clientChunkTexts !== undefined) {
        resultChunkTexts = clientChunkTexts;
    } else if (serverTextsPerDoc.length > 0) {
        const populated = serverTextsPerDoc.filter((t): t is string[] => t !== undefined);
        if (populated.length > 0 && populated.length !== serverTextsPerDoc.length) {
            throw new Error("response returned chunk texts for some documents but not others; expected all-or-nothing");
        }
        if (populated.length > 0) {
            resultChunkTexts = populated;
        }
    }

    return {
        results,
        totalTokens: response.usage?.totalTokens ?? 0,
        chunkTexts: resultChunkTexts,
        chunkerVersion: response.chunkerVersion,
        rawResponse: response,
    };
}

function isFlatStringArray(inputs: string[][] | string[]): inputs is string[] {
    return inputs.length > 0 && inputs.every((item) => typeof item === "string");
}

export function validateAndNormalizeContextualizedInputs(
    request: VoyageAI.ContextualizedEmbedRequest,
    chunkFn?: ChunkFn,
): VoyageAI.ContextualizedEmbedRequest {
    const { inputs, inputType, enableAutoChunking, chunkSize, chunkOverlap } = request;

    if (chunkFn !== undefined && enableAutoChunking) {
        throw new Error("chunkFn cannot be combined with enableAutoChunking: true");
    }

    const hasChunkSize = chunkSize !== undefined && chunkSize !== null;
    const hasChunkOverlap = chunkOverlap !== undefined && chunkOverlap !== null;

    if (!enableAutoChunking && (hasChunkSize || hasChunkOverlap)) {
        throw new Error("chunkSize and chunkOverlap require enableAutoChunking: true");
    }

    if (hasChunkSize && hasChunkOverlap && chunkOverlap >= chunkSize) {
        throw new Error(`chunkOverlap (${chunkOverlap}) must be less than chunkSize (${chunkSize})`);
    }

    if (hasChunkSize && chunkSize < 1) {
        throw new Error("chunkSize must be greater than or equal to 1");
    }

    if (hasChunkOverlap && chunkOverlap < 0) {
        throw new Error("chunkOverlap must be greater than or equal to 0");
    }

    if (hasChunkOverlap && !hasChunkSize) {
        throw new Error("chunkOverlap requires chunkSize");
    }

    if (!inputs || inputs.length === 0) {
        throw new Error("inputs must not be empty");
    }

    let normalizedInputs: string[][];

    if (isFlatStringArray(inputs)) {
        if (inputType !== "query" && !enableAutoChunking) {
            throw new Error("Flat string[] inputs require enableAutoChunking: true or inputType: 'query'");
        }
        normalizedInputs = inputs.map((s) => [s]);
    } else {
        normalizedInputs = inputs;
    }

    if (enableAutoChunking) {
        if (inputType !== "document") {
            throw new Error("enableAutoChunking: true requires inputType: 'document'");
        }
        for (let i = 0; i < normalizedInputs.length; i++) {
            if (normalizedInputs[i].length !== 1) {
                throw new Error(
                    `inputs[${i}] has ${normalizedInputs[i].length} chunks; auto-chunking expects one string per document`,
                );
            }
        }
    }

    return { ...request, inputs: normalizedInputs };
}

export function applyChunking(inputs: string[][], chunkFn: ChunkFn): string[][] {
    return inputs.map((doc) => doc.flatMap((text) => chunkFn(text)));
}

const DEFAULT_CHUNK_SIZE = 2048;
const SEPARATORS = [
    "\n\n",
    "\n",
    "．", // Fullwidth full stop
    "。", // Ideographic full stop
    "，", // Fullwidth comma
    "、", // Ideographic comma
    ".",
    ",",
    " ",
    "​", // Zero-width space
    "",
];

function recursiveSplit(text: string, separators: string[], chunkSize: number): string[] {
    if (text.length <= chunkSize) {
        return [text];
    }

    const sep = separators[0];
    const remainingSeparators = separators.slice(1);

    if (sep === undefined || sep === "") {
        const chunks: string[] = [];
        for (let i = 0; i < text.length; i += chunkSize) {
            chunks.push(text.slice(i, i + chunkSize));
        }
        return chunks;
    }

    const parts = text.split(sep);
    const chunks: string[] = [];
    let current = "";

    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const piece = i < parts.length - 1 ? part + sep : part;

        if (current.length + piece.length <= chunkSize) {
            current += piece;
        } else {
            if (current.length > 0) {
                chunks.push(current);
            }
            if (piece.length <= chunkSize) {
                current = piece;
            } else {
                const subChunks = recursiveSplit(piece, remainingSeparators, chunkSize);
                chunks.push(...subChunks.slice(0, -1));
                current = subChunks[subChunks.length - 1];
            }
        }
    }

    if (current.length > 0) {
        chunks.push(current);
    }

    return chunks;
}

function addOverlap(chunks: string[], overlap: number): string[] {
    if (overlap === 0 || chunks.length <= 1) return chunks;
    const result = [chunks[0]];
    for (let i = 1; i < chunks.length; i++) {
        const prev = chunks[i - 1];
        const overlapText = prev.slice(-overlap);
        result.push(overlapText + chunks[i]);
    }
    return result;
}

export function defaultChunkFn(chunkSize: number = DEFAULT_CHUNK_SIZE, chunkOverlap: number = 0): ChunkFn {
    return (text: string): string[] => {
        if (text.length === 0) {
            return [text];
        }
        const chunks = recursiveSplit(text, SEPARATORS, chunkSize);
        return addOverlap(chunks, chunkOverlap);
    };
}
