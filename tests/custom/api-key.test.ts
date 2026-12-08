/**
 * Voyage API key handling, as in the Python SDK (`api_key or default_api_key()`): an empty `apiKey`
 * counts as not given, and an empty key from either source means no key.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { BearerAuthProvider } from "../../src/auth/BearerAuthProvider";
import { type Provider, ProviderResolutionError, VoyageAIClient } from "../../src/extended/index";

const EMBED_BODY = {
    object: "list",
    data: [{ object: "embedding", embedding: [0.1, 0.2], index: 0 }],
    model: "voyage-3.5",
    usage: { total_tokens: 3 },
};

interface Call {
    url: string;
    authorization: string | null;
}

function stubFetch(): Call[] {
    const calls: Call[] = [];
    vi.stubGlobal("fetch", async (url: unknown, init: RequestInit = {}) => {
        calls.push({ url: String(url), authorization: new Headers(init.headers).get("authorization") });
        return new Response(JSON.stringify(EMBED_BODY), {
            status: 200,
            headers: { "content-type": "application/json" },
        });
    });
    return calls;
}

/** A provider that serves no model, so every call takes the Voyage API fallback path. */
const decliningProvider: Provider = {
    name: "test",
    resolve: async (model) => {
        throw new ProviderResolutionError(`no endpoint for ${model}`);
    },
};

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("Voyage API key", () => {
    test("an empty apiKey counts as not given, so VOYAGE_API_KEY applies", async () => {
        vi.stubEnv("VOYAGE_API_KEY", "env-key");
        const calls = stubFetch();
        await new VoyageAIClient({ apiKey: "" }).embed({ model: "voyage-3.5", input: "hi" });
        expect(calls).toEqual([{ url: "https://api.voyageai.com/v1/embeddings", authorization: "Bearer env-key" }]);
    });

    test("the key from VOYAGE_API_KEY also picks the base URL", async () => {
        vi.stubEnv("VOYAGE_API_KEY", "al-atlas-key");
        const calls = stubFetch();
        await new VoyageAIClient({ apiKey: "" }).embed({ model: "voyage-3.5", input: "hi" });
        expect(calls[0]?.url).toBe("https://ai.mongodb.com/v1/embeddings");
    });

    test.each([
        ["an empty VOYAGE_API_KEY", ""],
        ["no VOYAGE_API_KEY", undefined],
    ])("%s means no key: the call fails before anything is sent", async (_label, envKey) => {
        vi.stubEnv("VOYAGE_API_KEY", envKey as string);
        const calls = stubFetch();
        await expect(new VoyageAIClient({ apiKey: "" }).embed({ model: "voyage-3.5", input: "hi" })).rejects.toThrow(
            BearerAuthProvider.AUTH_CONFIG_ERROR_MESSAGE,
        );
        expect(calls).toEqual([]);
    });

    test("a non-empty apiKey wins over VOYAGE_API_KEY", async () => {
        vi.stubEnv("VOYAGE_API_KEY", "env-key");
        const calls = stubFetch();
        await new VoyageAIClient({ apiKey: "option-key" }).embed({ model: "voyage-3.5", input: "hi" });
        expect(calls[0]?.authorization).toBe("Bearer option-key");
    });

    test("an empty async apiKey supplier uses the environment key", async () => {
        vi.stubEnv("VOYAGE_API_KEY", "al-env-key");
        const calls = stubFetch();
        const apiKey = vi.fn(async () => "");
        await new VoyageAIClient({ apiKey }).embed({ model: "voyage-3.5", input: "hi" });
        expect(calls).toEqual([{ url: "https://ai.mongodb.com/v1/embeddings", authorization: "Bearer al-env-key" }]);
        expect(apiKey).toHaveBeenCalledOnce();
    });

    test("an empty supplier and no environment key fail before the request", async () => {
        vi.stubEnv("VOYAGE_API_KEY", undefined);
        const calls = stubFetch();
        const client = new VoyageAIClient({ apiKey: async () => "" });
        await expect(client.embed({ model: "voyage-3.5", input: "hi" })).rejects.toThrow(
            BearerAuthProvider.AUTH_CONFIG_ERROR_MESSAGE,
        );
        expect(calls).toEqual([]);
    });
});

describe("Voyage API key and the provider fallback", () => {
    test("with an empty apiKey and VOYAGE_API_KEY set, a model the provider cannot serve falls back", async () => {
        vi.stubEnv("VOYAGE_API_KEY", "env-key");
        vi.spyOn(process, "emitWarning").mockImplementation(() => {});
        const calls = stubFetch();
        await new VoyageAIClient({ apiKey: "", provider: decliningProvider }).embed({
            model: "voyage-3.5",
            input: "hi",
        });
        expect(calls).toEqual([{ url: "https://api.voyageai.com/v1/embeddings", authorization: "Bearer env-key" }]);
    });

    test("with no non-empty key anywhere there is no fallback: the resolution error propagates", async () => {
        vi.stubEnv("VOYAGE_API_KEY", "");
        const calls = stubFetch();
        await expect(
            new VoyageAIClient({ apiKey: "", provider: decliningProvider }).embed({ model: "voyage-3.5", input: "hi" }),
        ).rejects.toBeInstanceOf(ProviderResolutionError);
        expect(calls).toEqual([]);
    });

    test("a supplier returning no key preserves the provider resolution error", async () => {
        vi.stubEnv("VOYAGE_API_KEY", undefined);
        const calls = stubFetch();
        const client = new VoyageAIClient({ apiKey: async () => "", provider: decliningProvider });
        await expect(client.embed({ model: "voyage-3.5", input: "hi" })).rejects.toBeInstanceOf(
            ProviderResolutionError,
        );
        expect(calls).toEqual([]);
    });

    test("a provider that declines a model sends it to the Voyage API only with a key", async () => {
        vi.stubEnv("VOYAGE_API_KEY", "");
        const calls = stubFetch();
        const declineSilently: Provider = { name: "test", resolve: async () => undefined };
        await expect(
            new VoyageAIClient({ provider: declineSilently }).embed({ model: "voyage-3.5", input: "hi" }),
        ).rejects.toThrow(BearerAuthProvider.AUTH_CONFIG_ERROR_MESSAGE);
        expect(calls).toEqual([]);
    });
});
